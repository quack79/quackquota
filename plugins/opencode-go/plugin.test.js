import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeCtx } from "../test-helpers.js";

const AUTH_PATH = "~/.local/share/opencode/auth.json";

const loadPlugin = async () => {
  await import("./plugin.js");
  return globalThis.__openusage_plugin;
};

function setAuth(ctx, value = "go-key") {
  ctx.host.fs.writeText(
    AUTH_PATH,
    JSON.stringify({
      "opencode-go": { type: "api-key", key: value },
    }),
  );
}

const USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
const GO_STATUS_URL = "https://opencode.ai/console/api/go/status";

// Shape written by `opencode auth login` (OpenCode 2.x) into the credential table.
function oauthCredentialRow(overrides = {}) {
  return {
    integrationId: "opencode",
    value: JSON.stringify({
      type: "oauth",
      methodID: "device",
      refresh: "refresh-token",
      access: "console-access-token",
      expires: Date.parse("2026-04-01T00:00:00.000Z"),
      metadata: {
        server: "https://opencode.ai/console",
        accountID: "acc_1",
        email: "user@example.com",
        orgID: "org_1",
        orgName: "Personal",
      },
      ...overrides,
    }),
  };
}

function usageBody(overrides = {}) {
  return JSON.stringify({
    usage: {
      rolling: { status: "ok", percent: 2, resetsAt: "2026-03-06T15:30:00.000Z" },
      weekly: { status: "ok", percent: 5, resetsAt: "2026-03-09T00:00:00.000Z" },
      monthly: { status: "ok", percent: 42, resetsAt: "2026-03-25T07:53:16.000Z" },
      ...overrides,
    },
  });
}

// Routes http.request by URL; each value is a response object or a function.
function setHttp(ctx, routes) {
  ctx.host.http.request.mockImplementation((opts) => {
    const route = routes[opts.url];
    if (route === undefined) throw new Error("unexpected url " + opts.url);
    return typeof route === "function" ? route(opts) : route;
  });
}

function setHistoryQuery(ctx, rows, options = {}) {
  const list = Array.isArray(rows) ? rows : [];
  ctx.host.sqlite.query.mockImplementation((dbPath, sql) => {
    expect(dbPath).toBe("~/.local/share/opencode/opencode.db");

    if (String(sql).includes("FROM credential")) {
      if (options.credentialError) throw new Error("no such table: credential");
      return JSON.stringify(options.credentials || []);
    }

    if (String(sql).includes("SELECT 1 AS present")) {
      if (options.assertFilters !== false) {
        expect(String(sql)).toContain(
          "json_extract(data, '$.providerID') = 'opencode-go'",
        );
        expect(String(sql)).toContain(
          "json_extract(data, '$.role') = 'assistant'",
        );
        expect(String(sql)).toContain(
          "json_type(data, '$.cost') IN ('integer', 'real')",
        );
      }
      return JSON.stringify(list.length > 0 ? [{ present: 1 }] : []);
    }

    if (options.assertFilters !== false) {
      expect(String(sql)).toContain(
        "json_extract(data, '$.providerID') = 'opencode-go'",
      );
      expect(String(sql)).toContain(
        "json_extract(data, '$.role') = 'assistant'",
      );
      expect(String(sql)).toContain(
        "json_type(data, '$.cost') IN ('integer', 'real')",
      );
      expect(String(sql)).toContain(
        "COALESCE(json_extract(data, '$.time.created'), time_created)",
      );
    }

    return JSON.stringify(list);
  });
}

describe("opencode-go plugin", () => {
  beforeEach(() => {
    delete globalThis.__openusage_plugin;
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("ships plugin metadata with links and expected line layout", () => {
    const manifest = JSON.parse(
      readFileSync("plugins/opencode-go/plugin.json", "utf8"),
    );

    expect(manifest.id).toBe("opencode-go");
    expect(manifest.name).toBe("OpenCode Go");
    expect(manifest.brandColor).toBe("#000000");
    expect(manifest.links).toEqual([
      { label: "Console", url: "https://opencode.ai/auth" },
      { label: "Docs", url: "https://opencode.ai/docs/go/" },
    ]);
    expect(manifest.lines).toEqual([
      { type: "progress", label: "Session", scope: "overview", primaryOrder: 1 },
      { type: "progress", label: "Weekly", scope: "overview", period: "weekly" },
      { type: "progress", label: "Monthly", scope: "detail" },
    ]);
  });

  it("throws when neither auth nor local history is present", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, []);

    const plugin = await loadPlugin();
    expect(() => plugin.probe(ctx)).toThrow(
      "OpenCode Go not detected. Log in with `opencode auth login` or use OpenCode Go locally first.",
    );
    expect(ctx.host.http.request).not.toHaveBeenCalled();
  });

  it("still reports not detected on OpenCode 1.x databases without a credential table", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, [], { credentialError: true });

    const plugin = await loadPlugin();
    expect(() => plugin.probe(ctx)).toThrow("OpenCode Go not detected.");
  });

  it("reads account usage with the OpenCode 2.x CLI sign-in from the database", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: { status: 200, headers: {}, bodyText: usageBody() },
      [GO_STATUS_URL]: { status: 200, headers: {}, bodyText: JSON.stringify({ product: "go" }) },
    });

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.plan).toBe("Go");
    expect(result.lines).toEqual([
      {
        type: "progress",
        label: "Session",
        used: 2,
        limit: 100,
        format: { kind: "percent" },
        resetsAt: "2026-03-06T15:30:00.000Z",
        periodDurationMs: 5 * 60 * 60 * 1000,
      },
      {
        type: "progress",
        label: "Weekly",
        used: 5,
        limit: 100,
        format: { kind: "percent" },
        resetsAt: "2026-03-09T00:00:00.000Z",
        periodDurationMs: 7 * 24 * 60 * 60 * 1000,
      },
      {
        type: "progress",
        label: "Monthly",
        used: 42,
        limit: 100,
        format: { kind: "percent" },
        resetsAt: "2026-03-25T07:53:16.000Z",
        periodDurationMs: 30 * 24 * 60 * 60 * 1000,
      },
    ]);

    const usageCall = ctx.host.http.request.mock.calls[0][0];
    expect(usageCall.url).toBe(USAGE_URL);
    expect(usageCall.headers.Authorization).toBe("Bearer console-access-token");
    expect(usageCall.headers["x-opencode-org-id"]).toBe("org_1");
    const statusCall = ctx.host.http.request.mock.calls[1][0];
    expect(statusCall.url).toBe(GO_STATUS_URL);
    expect(statusCall.headers["x-org-id"]).toBe("org_1");
  });

  it("maps Go Plus and Go Teams plan names", async () => {
    for (const [product, plan] of [
      ["go-plus", "Go Plus"],
      ["go-teams", "Go Teams"],
      ["something-new", "Go"],
    ]) {
      delete globalThis.__openusage_plugin;
      vi.resetModules();
      const ctx = makeCtx();
      setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
      setHttp(ctx, {
        [USAGE_URL]: { status: 200, headers: {}, bodyText: usageBody() },
        [GO_STATUS_URL]: { status: 200, headers: {}, bodyText: JSON.stringify({ product }) },
      });
      const plugin = await loadPlugin();
      expect(plugin.probe(ctx).plan).toBe(plan);
    }
  });

  it("keeps showing usage when the plan lookup fails", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: { status: 200, headers: {}, bodyText: usageBody() },
      [GO_STATUS_URL]: () => {
        throw new Error("timeout");
      },
    });

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);
    expect(result.plan).toBe("Go");
    expect(result.lines).toHaveLength(3);
  });

  it("drops the placeholder session reset when the rolling window is untouched", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: {
        status: 200,
        headers: {},
        bodyText: usageBody({
          rolling: { status: "ok", percent: 0, resetsAt: "2026-03-06T17:00:01.000Z" },
        }),
      },
      [GO_STATUS_URL]: { status: 200, headers: {}, bodyText: JSON.stringify({ product: "go" }) },
    });

    const plugin = await loadPlugin();
    const session = plugin.probe(ctx).lines[0];
    expect(session.used).toBe(0);
    expect(session.resetsAt).toBeUndefined();
  });

  it("uses a legacy auth.json Go API key without org header or plan lookup", async () => {
    const ctx = makeCtx();
    setAuth(ctx);
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: { status: 200, headers: {}, bodyText: usageBody() },
    });

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.plan).toBe("Go");
    expect(ctx.host.http.request).toHaveBeenCalledTimes(1);
    const call = ctx.host.http.request.mock.calls[0][0];
    expect(call.headers.Authorization).toBe("Bearer go-key");
    expect(call.headers["x-opencode-org-id"]).toBeUndefined();
  });

  it("falls through a revoked auth.json key to the 2.x sign-in", async () => {
    const ctx = makeCtx();
    setAuth(ctx, "revoked-go-key");
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: (opts) =>
        opts.headers.Authorization === "Bearer console-access-token"
          ? { status: 200, headers: {}, bodyText: usageBody() }
          : { status: 401, headers: {}, bodyText: "{}" },
      [GO_STATUS_URL]: { status: 200, headers: {}, bodyText: JSON.stringify({ product: "go" }) },
    });

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.lines.map((line) => line.used)).toEqual([2, 5, 42]);
    const usageCalls = ctx.host.http.request.mock.calls
      .map(([opts]) => opts)
      .filter((opts) => opts.url === USAGE_URL);
    expect(usageCalls.map((opts) => opts.headers.Authorization)).toEqual([
      "Bearer revoked-go-key",
      "Bearer console-access-token",
    ]);
  });

  it("reports a plain 403 as an HTTP failure and keeps the history fallback", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(
      ctx,
      [{ createdMs: Date.parse("2026-03-06T11:00:00.000Z"), cost: 3 }],
      { credentials: [oauthCredentialRow()] },
    );
    setHttp(ctx, {
      [USAGE_URL]: {
        status: 403,
        headers: {},
        bodyText: JSON.stringify({ error: { type: "Forbidden" } }),
      },
    });

    const plugin = await loadPlugin();
    expect(plugin.probe(ctx).lines[0].used).toBe(25);
  });

  it("does not report a plain 403 as an expired sign-in", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: {
        status: 403,
        headers: {},
        bodyText: JSON.stringify({ error: { type: "Forbidden" } }),
      },
    });

    const plugin = await loadPlugin();
    expect(() => plugin.probe(ctx)).toThrow(
      "OpenCode Go usage request failed (HTTP 403).",
    );
  });

  it("rejects a null percent instead of showing it as 0% used", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: {
        status: 200,
        headers: {},
        bodyText: usageBody({
          rolling: { status: "ok", percent: null, resetsAt: "2026-03-06T15:30:00.000Z" },
        }),
      },
    });

    const plugin = await loadPlugin();
    expect(() => plugin.probe(ctx)).toThrow("Could not parse OpenCode Go usage data.");
  });

  it("uses the sign-in's Console server for both endpoints", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, [], {
      credentials: [
        oauthCredentialRow({
          metadata: {
            server: "https://console.example.com/console",
            orgID: "org_2",
          },
        }),
      ],
    });
    const usageUrl = "https://console.example.com/zen/go/v1/usage";
    const statusUrl = "https://console.example.com/console/api/go/status";
    setHttp(ctx, {
      [usageUrl]: { status: 200, headers: {}, bodyText: usageBody() },
      [statusUrl]: { status: 200, headers: {}, bodyText: JSON.stringify({ product: "go" }) },
    });

    const plugin = await loadPlugin();
    plugin.probe(ctx);

    expect(ctx.host.http.request.mock.calls.map(([opts]) => opts.url)).toEqual([
      usageUrl,
      statusUrl,
    ]);
  });

  it("accepts an API-key credential stored in the database", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, [], {
      credentials: [
        { integrationId: "opencode-go", value: JSON.stringify({ type: "api", key: "db-go-key" }) },
      ],
    });
    setHttp(ctx, {
      [USAGE_URL]: { status: 200, headers: {}, bodyText: usageBody() },
    });

    const plugin = await loadPlugin();
    plugin.probe(ctx);
    expect(ctx.host.http.request.mock.calls[0][0].headers.Authorization).toBe("Bearer db-go-key");
  });

  it("skips unusable credential rows", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, [], {
      credentials: [
        { integrationId: "opencode-go", value: "not-json" },
        { integrationId: "opencode", value: JSON.stringify({ type: "oauth", access: "" }) },
      ],
    });

    const plugin = await loadPlugin();
    expect(() => plugin.probe(ctx)).toThrow("OpenCode Go not detected.");
    expect(ctx.host.http.request).not.toHaveBeenCalled();
  });

  it("reports a missing Go subscription", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: {
        status: 403,
        headers: {},
        bodyText: JSON.stringify({ error: { type: "EntitlementError" } }),
      },
    });

    const plugin = await loadPlugin();
    expect(() => plugin.probe(ctx)).toThrow("No OpenCode Go subscription on this account.");
  });

  it("asks to sign in again when the CLI token is rejected", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: { status: 401, headers: {}, bodyText: "{}" },
    });

    const plugin = await loadPlugin();
    expect(() => plugin.probe(ctx)).toThrow(
      "OpenCode sign-in expired. Run `opencode auth login` again.",
    );
  });

  it("surfaces the API failure when there is no local history to fall back on", async () => {
    const ctx = makeCtx();
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: () => {
        throw new Error("offline");
      },
    });

    const plugin = await loadPlugin();
    expect(() => plugin.probe(ctx)).toThrow("Request failed. Check your connection.");
  });

  it("falls back to local history when the API is unavailable", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(
      ctx,
      [{ createdMs: Date.parse("2026-03-06T11:00:00.000Z"), cost: 3 }],
      { credentials: [oauthCredentialRow()] },
    );
    setHttp(ctx, {
      [USAGE_URL]: { status: 502, headers: {}, bodyText: "bad gateway" },
    });

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);
    expect(result.plan).toBe("Go");
    expect(result.lines[0].used).toBe(25);
  });

  it("falls back to local history when the usage payload is malformed", async () => {
    const ctx = makeCtx();
    setHistoryQuery(
      ctx,
      [{ createdMs: Date.now() - 1000, cost: 1.2 }],
      { credentials: [oauthCredentialRow()] },
    );
    setHttp(ctx, {
      [USAGE_URL]: { status: 200, headers: {}, bodyText: JSON.stringify({ usage: { rolling: {} } }) },
    });

    const plugin = await loadPlugin();
    expect(plugin.probe(ctx).lines[0].used).toBe(10);
  });

  it("enables with history only when auth is absent", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-03-06T11:00:00.000Z"), cost: 3 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.plan).toBe("Go");
    expect(result.lines[0].used).toBe(25);
  });

  it("uses row timestamp fallback when JSON timestamp is missing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-03-06T09:30:00.000Z"), cost: 1.2 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.lines[0].used).toBe(10);
    expect(result.lines[0].resetsAt).toBe("2026-03-06T14:30:00.000Z");
  });

  it("counts only the rolling 5h window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-03-06T06:30:00.000Z"), cost: 9 },
      { createdMs: Date.parse("2026-03-06T08:00:00.000Z"), cost: 2.4 },
      { createdMs: Date.parse("2026-03-06T10:00:00.000Z"), cost: 1.2 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.lines[0].used).toBe(30);
    expect(result.lines[0].resetsAt).toBe("2026-03-06T13:00:00.000Z");
  });

  it("uses UTC Monday boundaries for weekly aggregation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-03-01T23:59:59.000Z"), cost: 10 },
      { createdMs: Date.parse("2026-03-02T00:00:00.000Z"), cost: 6 },
      { createdMs: Date.parse("2026-03-05T09:00:00.000Z"), cost: 3 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);
    const weeklyLine = result.lines.find((line) => line.label === "Weekly");

    expect(weeklyLine.used).toBe(30);
    expect(weeklyLine.resetsAt).toBe("2026-03-09T00:00:00.000Z");
  });

  it("uses the earliest local usage timestamp as the monthly anchor", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-02-25T07:53:16.000Z"), cost: 2.181 },
      { createdMs: Date.parse("2026-03-01T00:00:00.000Z"), cost: 0.2 },
      { createdMs: Date.parse("2026-03-04T12:00:00.000Z"), cost: 0.2904 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);
    const monthlyLine = result.lines.find((line) => line.label === "Monthly");

    expect(monthlyLine.used).toBe(4.5);
    expect(monthlyLine.resetsAt).toBe("2026-03-25T07:53:16.000Z");
    expect(monthlyLine.periodDurationMs).toBe(28 * 24 * 60 * 60 * 1000);
  });

  it("clamps percentages at 100", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-06T12:00:00.000Z"));

    const ctx = makeCtx();
    setHistoryQuery(ctx, [
      { createdMs: Date.parse("2026-03-06T11:00:00.000Z"), cost: 40 },
    ]);

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.lines[0].used).toBe(100);
  });

  it("reads account usage even when sqlite is unreadable but auth.json has a key", async () => {
    const ctx = makeCtx();
    setAuth(ctx);
    ctx.host.sqlite.query.mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    setHttp(ctx, {
      [USAGE_URL]: { status: 200, headers: {}, bodyText: usageBody() },
    });

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);
    expect(result.plan).toBe("Go");
    expect(result.lines.map((line) => line.used)).toEqual([2, 5, 42]);
  });

  it("returns a soft empty state when history exists but its rows are unreadable", async () => {
    const ctx = makeCtx();
    ctx.host.sqlite.query.mockImplementation((dbPath, sql) => {
      if (String(sql).includes("FROM credential")) return "[]";
      if (String(sql).includes("SELECT 1 AS present")) return JSON.stringify([{ present: 1 }]);
      throw new Error("disk I/O error");
    });

    const plugin = await loadPlugin();
    expect(plugin.probe(ctx)).toEqual({
      plan: "Go",
      lines: [
        {
          type: "badge",
          label: "Status",
          text: "No usage data",
          color: "#a3a3a3",
        },
      ],
    });
  });

  it("returns a soft empty state when history rows come back as malformed JSON", async () => {
    const ctx = makeCtx();
    ctx.host.sqlite.query.mockImplementation((dbPath, sql) => {
      if (String(sql).includes("FROM credential")) return "[]";
      if (String(sql).includes("SELECT 1 AS present")) return JSON.stringify([{ present: 1 }]);
      return "not-json";
    });

    const plugin = await loadPlugin();
    expect(plugin.probe(ctx)).toEqual({
      plan: "Go",
      lines: [
        {
          type: "badge",
          label: "Status",
          text: "No usage data",
          color: "#a3a3a3",
        },
      ],
    });
  });

  it("reads the macOS OpenCode auth and database paths", async () => {
    const ctx = makeCtx();
    ctx.app.platform = "macos";
    setAuth(ctx, "mac-go-key");
    setHistoryQuery(ctx, [], { credentials: [oauthCredentialRow()] });
    setHttp(ctx, {
      [USAGE_URL]: { status: 200, headers: {}, bodyText: usageBody() },
    });

    const plugin = await loadPlugin();
    const result = plugin.probe(ctx);

    expect(result.plan).toBe("Go");
    expect(ctx.host.fs.exists(AUTH_PATH)).toBe(true);
    expect(ctx.host.http.request).toHaveBeenCalledTimes(1);
    const call = ctx.host.http.request.mock.calls[0][0];
    expect(call.headers.Authorization).toBe("Bearer mac-go-key");
  });
});
