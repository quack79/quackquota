import { beforeEach, describe, expect, it, vi } from "vitest"
import { makeCtx } from "../test-helpers.js"

const TOKEN_PATH = "~/.aws/sso/cache/kiro-auth-token.json"
const PROFILE_PATH = "~/Library/Application Support/Kiro/User/globalStorage/kiro.kiroagent/profile.json"
const LOG_PATH =
  "~/Library/Application Support/Kiro/logs/20260406T235910/window1/exthost/kiro.kiroAgent/q-client.log"

const loadPlugin = async () => {
  await import("./plugin.js")
  return globalThis.__openusage_plugin
}

const makeToken = (overrides = {}) => ({
  accessToken: "kiro-access-token",
  refreshToken: "kiro-refresh-token",
  expiresAt: "2026-02-02T01:00:00.000Z",
  authMethod: "social",
  provider: "Google",
  profileArn: "arn:aws:codewhisperer:us-east-1:699475941385:profile/EHGA3GRVQMUK",
  ...overrides,
})

const makeStatePayload = (overrides = {}) => ({
  "kiro.resourceNotifications.usageState": {
    usageBreakdowns: [
      {
        type: "CREDIT",
        currentUsage: 0,
        usageLimit: 50,
        resetDate: "2026-05-01T00:00:00.000Z",
        displayName: "Credit",
        displayNamePlural: "Credits",
        freeTrialUsage: {
          currentUsage: 106.11,
          usageLimit: 500,
          expiryDate: "2026-05-03T15:09:55.196Z",
        },
      },
    ],
    timestamp: Date.parse("2026-02-01T23:58:00.000Z"),
    ...overrides,
  },
})

const makeUsageOutput = (overrides = {}) => ({
  nextDateReset: "2026-05-01T00:00:00.000Z",
  overageConfiguration: { overageStatus: "DISABLED" },
  subscriptionInfo: {
    subscriptionTitle: "KIRO FREE",
    type: "Q_DEVELOPER_STANDALONE_FREE",
  },
  usageBreakdownList: [
    {
      resourceType: "CREDIT",
      currentUsage: 0,
      currentUsageWithPrecision: 0,
      usageLimit: 50,
      usageLimitWithPrecision: 50,
      nextDateReset: "2026-05-01T00:00:00.000Z",
      displayName: "Credit",
      displayNamePlural: "Credits",
      freeTrialInfo: {
        currentUsage: 106,
        currentUsageWithPrecision: 106.11,
        usageLimit: 500,
        usageLimitWithPrecision: 500,
        freeTrialStatus: "ACTIVE",
        freeTrialExpiry: "2026-05-03T15:09:55.196Z",
      },
      bonuses: [],
    },
  ],
  ...overrides,
})

const writeToken = (ctx, token = makeToken()) => {
  ctx.host.fs.writeText(TOKEN_PATH, JSON.stringify(token, null, 2))
}

const writeProfile = (ctx, arn = makeToken().profileArn) => {
  ctx.host.fs.writeText(PROFILE_PATH, JSON.stringify({ arn, name: "Google" }, null, 2))
}

const mockStateDb = (ctx, payload) => {
  ctx.host.sqlite.query.mockImplementation((db, sql) => {
    if (String(sql).includes("kiro.kiroAgent")) {
      return JSON.stringify([{ value: JSON.stringify(payload) }])
    }
    return JSON.stringify([])
  })
}

const writeUsageLog = (
  ctx,
  output = makeUsageOutput(),
  loggedAt = "2026-02-01 23:57:00.000",
  logPath = LOG_PATH
) => {
  const line =
    loggedAt +
    ' [info] ' +
    JSON.stringify({
      clientName: "CodeWhispererRuntimeClient",
      commandName: "GetUsageLimitsCommand",
      input: {
        origin: "AI_EDITOR",
        profileArn: makeToken().profileArn,
        resourceType: "AGENTIC_REQUEST",
      },
      output,
    })
  ctx.host.fs.writeText(logPath, line + "\n")
}

describe("kiro plugin", () => {
  beforeEach(() => {
    delete globalThis.__openusage_plugin
    vi.resetModules()
  })

  it("throws when auth token is missing", async () => {
    const ctx = makeCtx()
    const plugin = await loadPlugin()
    expect(() => plugin.probe(ctx)).toThrow("Open Kiro and sign in, then try again.")
  })

  it("uses local usage state and usage log metadata without hitting the network", async () => {
    const ctx = makeCtx()
    writeToken(ctx)
    mockStateDb(ctx, makeStatePayload())
    writeUsageLog(ctx, makeUsageOutput({
      usageBreakdownList: [
        {
          resourceType: "CREDIT",
          currentUsage: 1,
          currentUsageWithPrecision: 1,
          usageLimit: 50,
          usageLimitWithPrecision: 50,
          nextDateReset: "2026-05-01T00:00:00.000Z",
          displayName: "Credit",
          displayNamePlural: "Credits",
          freeTrialInfo: {
            currentUsage: 99,
            currentUsageWithPrecision: 99.5,
            usageLimit: 500,
            usageLimitWithPrecision: 500,
            freeTrialStatus: "ACTIVE",
            freeTrialExpiry: "2026-05-03T15:09:55.196Z",
          },
          bonuses: [],
        },
      ],
    }))

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.plan).toBe("Kiro Free")
    expect(result.lines.find((line) => line.label === "Credits")).toMatchObject({
      used: 0,
      limit: 50,
      format: { kind: "count", suffix: "credits" },
    })
    expect(result.lines.find((line) => line.label === "Bonus Credits")).toMatchObject({
      used: 106.11,
      limit: 500,
      format: { kind: "count", suffix: "credits" },
    })
    expect(result.lines.find((line) => line.label === "Overages")).toMatchObject({
      type: "badge",
      text: "Disabled",
    })
    expect(ctx.host.http.request).not.toHaveBeenCalled()
  })

  it("falls back to the latest usage log when sqlite state is missing", async () => {
    const ctx = makeCtx()
    writeToken(ctx)
    writeUsageLog(ctx)
    ctx.host.http.request.mockReturnValue({
      status: 503,
      headers: {},
      bodyText: "{}",
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.plan).toBe("Kiro Free")
    expect(result.lines.find((line) => line.label === "Credits")).toMatchObject({
      used: 0,
      limit: 50,
    })
    expect(result.lines.find((line) => line.label === "Bonus Credits")).toMatchObject({
      used: 106.11,
      limit: 500,
    })
    expect(ctx.host.http.request).toHaveBeenCalledTimes(1)
  })

  it("refreshes an expired token and fetches live usage when local data is unavailable", async () => {
    const ctx = makeCtx()
    writeToken(ctx, makeToken({ accessToken: "", expiresAt: "2026-02-01T00:00:00.000Z" }))
    writeProfile(ctx)

    ctx.host.http.request.mockImplementation((opts) => {
      if (String(opts.url).includes("/refreshToken")) {
        expect(JSON.parse(opts.bodyText)).toEqual({ refreshToken: "kiro-refresh-token" })
        return {
          status: 200,
          headers: {},
          bodyText: JSON.stringify({
            accessToken: "refreshed-access-token",
            refreshToken: "refreshed-refresh-token",
            expiresIn: 3600,
            profileArn: makeToken().profileArn,
          }),
        }
      }

      expect(String(opts.url)).toContain("https://q.us-east-1.amazonaws.com/getUsageLimits?")
      expect(opts.headers.Authorization).toBe("Bearer refreshed-access-token")
      return {
        status: 200,
        headers: {},
        bodyText: JSON.stringify(makeUsageOutput()),
      }
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.plan).toBe("Kiro Free")
    expect(result.lines.find((line) => line.label === "Credits")).toBeTruthy()
    const savedToken = JSON.parse(ctx.host.fs.readText(TOKEN_PATH))
    expect(savedToken.accessToken).toBe("refreshed-access-token")
    expect(savedToken.refreshToken).toBe("refreshed-refresh-token")
  })

  it("adds TokenType for external IdP live requests", async () => {
    const ctx = makeCtx()
    writeToken(ctx, makeToken({
      authMethod: "external_idp",
      provider: "ExternalIdp",
      accessToken: "external-idp-token",
      refreshToken: "external-idp-refresh",
      profileArn: "",
    }))
    writeProfile(ctx)

    ctx.host.http.request.mockImplementation((opts) => ({
      status: 200,
      headers: {},
      bodyText: JSON.stringify(makeUsageOutput()),
    }))

    const plugin = await loadPlugin()
    plugin.probe(ctx)

    const usageRequest = ctx.host.http.request.mock.calls.find(
      ([opts]) => String(opts.url).includes("/getUsageLimits?")
    )[0]
    expect(usageRequest.headers.TokenType).toBe("EXTERNAL_IDP")
  })

  it("falls back to stale local data when live fetch fails", async () => {
    const ctx = makeCtx()
    writeToken(ctx)
    mockStateDb(ctx, makeStatePayload({
      timestamp: Date.parse("2026-02-01T23:30:00.000Z"),
    }))

    ctx.host.http.request.mockReturnValue({
      status: 503,
      headers: {},
      bodyText: "{}",
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines.find((line) => line.label === "Credits")).toMatchObject({
      used: 0,
      limit: 50,
    })
    expect(result.plan).toBeUndefined()
  })

  it("uses the macOS Kiro state db and profile paths when platform is macos", async () => {
    const ctx = makeCtx()
    ctx.app.platform = "macos"
    writeToken(ctx, makeToken({ accessToken: "", expiresAt: "2026-02-01T00:00:00.000Z", profileArn: "" }))
    writeProfile(ctx)
    mockStateDb(ctx, makeStatePayload())
    ctx.host.http.request.mockReturnValue({ status: 500, headers: {}, bodyText: "{}" })
    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)
    expect(result.plan).toBeUndefined()
    expect(result.lines.find((line) => line.label === "Credits")).toBeTruthy()
    expect(ctx.host.sqlite.query.mock.calls[0][0]).toBe(
      "~/Library/Application Support/Kiro/User/globalStorage/state.vscdb"
    )
    expect(ctx.host.http.request).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken" })
    )
  })

  it("uses the Windows Kiro state db and profile paths when platform is windows", async () => {
    const ctx = makeCtx()
    ctx.app.platform = "windows"
    const WIN_STATE_DB = "~/AppData/Roaming/Kiro/User/globalStorage/state.vscdb"
    const WIN_PROFILE = "~/AppData/Roaming/Kiro/User/globalStorage/kiro.kiroagent/profile.json"
    writeToken(ctx, makeToken({ accessToken: "", expiresAt: "2026-02-01T00:00:00.000Z", profileArn: "" }))
    ctx.host.fs.writeText(WIN_PROFILE, JSON.stringify({ arn: makeToken().profileArn, name: "Google" }))
    ctx.host.sqlite.query.mockImplementation((db) =>
      db === WIN_STATE_DB ? JSON.stringify([{ value: JSON.stringify(makeStatePayload()) }]) : "[]"
    )
    ctx.host.http.request.mockReturnValue({ status: 500, headers: {}, bodyText: "{}" })
    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)
    expect(result.lines.find((line) => line.label === "Credits")).toBeTruthy()
    expect(ctx.host.sqlite.query.mock.calls[0][0]).toBe(WIN_STATE_DB)
    expect(ctx.host.http.request).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken" })
    )
  })

  it("does not merge sqlite state and logs from different Kiro roots on unknown platforms", async () => {
    const ctx = makeCtx()
    ctx.app.platform = "unknown"
    writeToken(ctx)
    const macStateDb = "~/Library/Application Support/Kiro/User/globalStorage/state.vscdb"
    const winLogPath =
      "~/AppData/Roaming/Kiro/logs/20260406T235910/window1/exthost/kiro.kiroAgent/q-client.log"
    ctx.host.sqlite.query.mockImplementation((db, sql) => {
      if (db === macStateDb && String(sql).includes("kiro.kiroAgent")) {
        return JSON.stringify([{ value: JSON.stringify(makeStatePayload()) }])
      }
      return JSON.stringify([])
    })
    writeUsageLog(
      ctx,
      makeUsageOutput({
        subscriptionInfo: { subscriptionTitle: "KIRO PRO", type: "Q_DEVELOPER_STANDALONE_PRO" },
        usageBreakdownList: [
          {
            resourceType: "CREDIT",
            currentUsage: 9,
            currentUsageWithPrecision: 9,
            usageLimit: 77,
            usageLimitWithPrecision: 77,
            nextDateReset: "2026-05-01T00:00:00.000Z",
            displayName: "Credit",
            displayNamePlural: "Credits",
            bonuses: [],
          },
        ],
      }),
      "2026-02-01 23:57:00.000",
      winLogPath
    )
    ctx.host.http.request.mockReturnValue({ status: 503, headers: {}, bodyText: "{}" })
    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.plan).toBeUndefined()
    expect(result.lines.find((line) => line.label === "Credits")).toMatchObject({ used: 0, limit: 50 })
    expect(result.lines.find((line) => line.label === "Bonus Credits")).toMatchObject({ used: 106.11, limit: 500 })
    expect(ctx.host.sqlite.query.mock.calls.map((call) => call[0])).toEqual([macStateDb])
  })

  it("falls through a malformed sqlite value in an earlier Kiro root", async () => {
    const ctx = makeCtx()
    ctx.app.platform = "unknown"
    writeToken(ctx)
    const macStateDb = "~/Library/Application Support/Kiro/User/globalStorage/state.vscdb"
    const winStateDb = "~/AppData/Roaming/Kiro/User/globalStorage/state.vscdb"
    ctx.host.sqlite.query.mockImplementation((db, sql) => {
      if (!String(sql).includes("kiro.kiroAgent")) return JSON.stringify([])
      if (db === macStateDb) return JSON.stringify([{ value: "not-json" }])
      if (db === winStateDb) {
        return JSON.stringify([
          {
            value: JSON.stringify(
              makeStatePayload({
                usageBreakdowns: [
                  {
                    type: "CREDIT",
                    currentUsage: 5,
                    usageLimit: 80,
                    resetDate: "2026-05-01T00:00:00.000Z",
                    displayName: "Credit",
                    displayNamePlural: "Credits",
                  },
                ],
              })
            ),
          },
        ])
      }
      return JSON.stringify([])
    })
    ctx.host.http.request.mockReturnValue({ status: 503, headers: {}, bodyText: "{}" })
    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines.find((line) => line.label === "Credits")).toMatchObject({ used: 5, limit: 80 })
    expect(ctx.host.sqlite.query.mock.calls.map((call) => call[0])).toEqual([macStateDb, winStateDb])
  })

  it("uses profile, sqlite state, and log data from the same selected Kiro root", async () => {
    const ctx = makeCtx()
    ctx.app.platform = "unknown"
    const macProfile = "~/Library/Application Support/Kiro/User/globalStorage/kiro.kiroagent/profile.json"
    const winProfile = "~/AppData/Roaming/Kiro/User/globalStorage/kiro.kiroagent/profile.json"
    const macStateDb = "~/Library/Application Support/Kiro/User/globalStorage/state.vscdb"
    const winStateDb = "~/AppData/Roaming/Kiro/User/globalStorage/state.vscdb"
    const macLogPath =
      "~/Library/Application Support/Kiro/logs/20260406T235910/window1/exthost/kiro.kiroAgent/q-client.log"
    const winLogPath =
      "~/AppData/Roaming/Kiro/logs/20260406T235910/window1/exthost/kiro.kiroAgent/q-client.log"
    const macProfileArn = "arn:aws:codewhisperer:us-west-2:111111111111:profile/MAC"
    const winProfileArn = "arn:aws:codewhisperer:eu-west-1:222222222222:profile/WIN"
    writeToken(ctx, makeToken({ profileArn: "" }))
    ctx.host.fs.writeText(macProfile, JSON.stringify({ arn: macProfileArn, name: "Mac" }))
    ctx.host.fs.writeText(winProfile, JSON.stringify({ arn: winProfileArn, name: "Win" }))
    ctx.host.sqlite.query.mockImplementation((db, sql) => {
      if (!String(sql).includes("kiro.kiroAgent")) return JSON.stringify([])
      if (db === macStateDb) {
        return JSON.stringify([
          {
            value: JSON.stringify(
              makeStatePayload({
                timestamp: Date.parse("2026-02-01T23:30:00.000Z"),
                usageBreakdowns: [
                  {
                    type: "CREDIT",
                    currentUsage: 3,
                    usageLimit: 30,
                    resetDate: "2026-05-01T00:00:00.000Z",
                    displayName: "Credit",
                    displayNamePlural: "Credits",
                  },
                ],
              })
            ),
          },
        ])
      }
      if (db === winStateDb) {
        return JSON.stringify([
          {
            value: JSON.stringify(
              makeStatePayload({
                usageBreakdowns: [
                  {
                    type: "CREDIT",
                    currentUsage: 9,
                    usageLimit: 90,
                    resetDate: "2026-05-01T00:00:00.000Z",
                    displayName: "Credit",
                    displayNamePlural: "Credits",
                  },
                ],
              })
            ),
          },
        ])
      }
      return JSON.stringify([])
    })
    writeUsageLog(
      ctx,
      makeUsageOutput({
        subscriptionInfo: { subscriptionTitle: "KIRO MAC", type: "Q_DEVELOPER_STANDALONE_FREE" },
      }),
      "2026-02-01 23:57:00.000",
      macLogPath
    )
    writeUsageLog(
      ctx,
      makeUsageOutput({
        subscriptionInfo: { subscriptionTitle: "KIRO WIN", type: "Q_DEVELOPER_STANDALONE_FREE" },
      }),
      "2026-02-01 23:57:00.000",
      winLogPath
    )
    ctx.host.http.request.mockReturnValue({ status: 503, headers: {}, bodyText: "{}" })
    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    const liveRequest = ctx.host.http.request.mock.calls.find(([opts]) =>
      String(opts.url).includes("getUsageLimits?")
    )
    expect(liveRequest).toBeTruthy()
    expect(liveRequest[0].url).toContain("q.us-west-2.amazonaws.com")
    expect(liveRequest[0].url).toContain(encodeURIComponent(macProfileArn))
    expect(result.plan).toBe("Kiro Mac")
    expect(result.lines.find((line) => line.label === "Credits")).toMatchObject({ used: 3, limit: 30 })
    expect(result.lines.find((line) => line.label === "Bonus Credits")).toBeUndefined()
    expect(ctx.host.sqlite.query.mock.calls.map((call) => call[0])).toEqual([macStateDb])
  })

  it("probes all Kiro base paths for unknown platforms", async () => {
    const ctx = makeCtx()
    ctx.app.platform = "unknown"
    writeToken(ctx)
    const macStateDb = "~/Library/Application Support/Kiro/User/globalStorage/state.vscdb"
    ctx.host.sqlite.query.mockImplementation((db) => {
      if (db === macStateDb) return "not-json"
      return "[]"
    })
    const plugin = await loadPlugin()
    try {
      plugin.probe(ctx)
    } catch {
      // No probe data on any platform; the point is the DB probe order.
    }
    expect(ctx.host.sqlite.query.mock.calls.map((call) => call[0])).toEqual([
      macStateDb,
      "~/AppData/Roaming/Kiro/User/globalStorage/state.vscdb",
      "~/.config/Kiro/User/globalStorage/state.vscdb",
    ])
  })
})
