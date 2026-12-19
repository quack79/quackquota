import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { makeCtx } from "../test-helpers.js"

let plugin = null

beforeAll(async () => {
  await import("./plugin.js")
  plugin = globalThis.__openusage_plugin
})

beforeEach(() => {
  plugin?._resetState()
})

const b64url = (value) => Buffer.from(JSON.stringify(value)).toString("base64url")
const makeJwt = (payload) =>
  b64url({ alg: "HS256", typ: "JWT" }) + "." + b64url(payload) + ".signature"

const usageResponse = (utilization) => ({
  status: 200,
  bodyText: JSON.stringify({
    five_hour: { utilization, resets_at: null },
  }),
})

describe("claude account support", () => {
  it("probes two accounts with distinct usage responses and plans", () => {
    const folderCtx = makeCtx()
    folderCtx.account = {
      id: "claude:11111111",
      providerId: "claude",
      kind: "folder",
      configDir: "~/.claude-work",
      label: "Work",
    }
    folderCtx.host.fs.writeText(
      "~/.claude-work/.credentials.json",
      JSON.stringify({
        claudeAiOauth: {
          accessToken: "folder-token",
          subscriptionType: "pro",
          expiresAt: Date.now() + 3600000,
        },
      })
    )
    folderCtx.host.http.request.mockImplementation((opts) => {
      if (opts.headers.Authorization === "Bearer folder-token") return usageResponse(11)
      throw new Error("unexpected authorization: " + opts.headers.Authorization)
    })

    const vaultCtx = makeCtx()
    vaultCtx.account = {
      id: "claude:22222222",
      providerId: "claude",
      kind: "vault",
      credentialsText: JSON.stringify({
        claudeAiOauth: {
          accessToken: "vault-token",
          subscriptionType: "team",
          expiresAt: Date.now() + 3600000,
        },
      }),
      label: "Personal",
    }
    vaultCtx.host.http.request.mockImplementation((opts) => {
      if (opts.headers.Authorization === "Bearer vault-token") return usageResponse(22)
      throw new Error("unexpected authorization: " + opts.headers.Authorization)
    })

    const folderResult = plugin.probe(folderCtx)
    const vaultResult = plugin.probe(vaultCtx)

    expect(folderResult.plan).toBe("Pro")
    expect(folderResult.lines.find((l) => l.label === "Session").used).toBe(11)
    expect(vaultResult.plan).toBe("Team")
    expect(vaultResult.lines.find((l) => l.label === "Session").used).toBe(22)
    expect(folderCtx.host.http.request).toHaveBeenCalledTimes(1)
    expect(vaultCtx.host.http.request).toHaveBeenCalledTimes(1)
    expect(vaultCtx.host.keychain.readGenericPassword).not.toHaveBeenCalled()
    expect(vaultCtx.host.keychain.readGenericPasswordForCurrentUser).not.toHaveBeenCalled()
  })

  it("writes refreshed vault credentials through host.accounts.writeSecret", () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "claude:aaaaaaaa",
      providerId: "claude",
      kind: "vault",
      credentialsText: JSON.stringify({
        claudeAiOauth: {
          accessToken: "old-vault-token",
          refreshToken: "old-refresh",
          expiresAt: 1,
          subscriptionType: "pro",
        },
      }),
    }
    const writeSecret = vi.fn()
    ctx.host.accounts = { readSecret: vi.fn(), writeSecret }
    ctx.host.http.request.mockImplementation((opts) => {
      if (String(opts.url).indexOf("/oauth/token") !== -1) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            access_token: "new-vault-token",
            refresh_token: "new-refresh",
            expires_in: 3600,
          }),
        }
      }
      if (opts.headers.Authorization === "Bearer new-vault-token") return usageResponse(33)
      throw new Error("unexpected auth: " + opts.headers.Authorization)
    })

    const result = plugin.probe(ctx)

    expect(result.lines.find((l) => l.label === "Session").used).toBe(33)
    expect(writeSecret).toHaveBeenCalledTimes(1)
    expect(writeSecret).toHaveBeenCalledWith(
      "claude:aaaaaaaa",
      expect.any(String)
    )
    const saved = JSON.parse(writeSecret.mock.calls[0][1])
    expect(saved.claudeAiOauth.accessToken).toBe("new-vault-token")
    expect(saved.claudeAiOauth.refreshToken).toBe("new-refresh")
    expect(ctx.host.fs.writeText).not.toHaveBeenCalled()
    expect(ctx.host.keychain.writeGenericPassword).not.toHaveBeenCalled()
    expect(ctx.host.keychain.writeGenericPasswordForCurrentUser).not.toHaveBeenCalled()
  })

  it("reads and writes folder account credentials in its config directory", () => {
    const ctx = makeCtx()
    const folder = "~/.claude-work"
    ctx.account = {
      id: "claude:bbbbbbbb",
      providerId: "claude",
      kind: "folder",
      configDir: folder,
    }
    ctx.host.fs.writeText(
      folder + "/.credentials.json",
      JSON.stringify({
        claudeAiOauth: {
          accessToken: "old-folder-token",
          refreshToken: "old-refresh",
          expiresAt: 1,
          subscriptionType: "pro",
        },
      })
    )
    ctx.host.fs.writeText.mockClear()
    ctx.host.http.request.mockImplementation((opts) => {
      if (String(opts.url).indexOf("/oauth/token") !== -1) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            access_token: "new-folder-token",
            refresh_token: "new-refresh",
            expires_in: 3600,
          }),
        }
      }
      if (opts.headers.Authorization === "Bearer new-folder-token") return usageResponse(44)
      throw new Error("unexpected auth: " + opts.headers.Authorization)
    })

    const result = plugin.probe(ctx)

    expect(result.lines.find((l) => l.label === "Session").used).toBe(44)
    expect(ctx.host.fs.writeText).toHaveBeenCalledTimes(1)
    expect(ctx.host.fs.writeText).toHaveBeenCalledWith(
      folder + "/.credentials.json",
      expect.any(String)
    )
    const saved = JSON.parse(ctx.host.fs.writeText.mock.calls[0][1])
    expect(saved.claudeAiOauth.accessToken).toBe("new-folder-token")
    expect(ctx.host.ccusage.query).toHaveBeenCalledWith(
      expect.objectContaining({ homePath: folder })
    )
    expect(ctx.host.keychain.readGenericPassword).not.toHaveBeenCalled()
    expect(ctx.host.keychain.readGenericPasswordForCurrentUser).not.toHaveBeenCalled()
    expect(ctx.host.keychain.writeGenericPassword).not.toHaveBeenCalled()
    expect(ctx.host.keychain.writeGenericPasswordForCurrentUser).not.toHaveBeenCalled()
  })

  it("throws a clear error when vault refresh needs writeSecret but host.accounts is absent", () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "claude:cccccccc",
      providerId: "claude",
      kind: "vault",
      credentialsText: JSON.stringify({
        claudeAiOauth: {
          accessToken: "old-vault-token",
          refreshToken: "old-refresh",
          expiresAt: 1,
        },
      }),
    }
    ctx.host.http.request.mockReturnValue({
      status: 200,
      bodyText: JSON.stringify({
        access_token: "new-vault-token",
        refresh_token: "new-refresh",
        expires_in: 3600,
      }),
    })

    expect(() => plugin.probe(ctx)).toThrow(
      "Cannot save credentials: host account secret storage is unavailable."
    )
  })

  it("extracts account identity from JWT claims into the probe result", () => {
    const ctx = makeCtx()
    const token = makeJwt({
      sub: "user-123",
      email: "alice@example.com",
      org_name: "Acme",
    })
    ctx.host.fs.writeText(
      "~/.claude/.credentials.json",
      JSON.stringify({
        claudeAiOauth: {
          accessToken: token,
          subscriptionType: "pro",
          expiresAt: Date.now() + 3600000,
        },
      })
    )
    ctx.host.http.request.mockReturnValue(usageResponse(55))

    const result = plugin.probe(ctx)

    expect(result.account).toEqual({
      key: "user-123",
      email: "alice@example.com",
      organization: "Acme",
    })
  })

  it("does not add account identity for default opaque tokens", () => {
    const ctx = makeCtx()
    ctx.host.fs.writeText(
      "~/.claude/.credentials.json",
      JSON.stringify({
        claudeAiOauth: {
          accessToken: "opaque-token",
          subscriptionType: "pro",
          expiresAt: Date.now() + 3600000,
        },
      })
    )
    ctx.host.http.request.mockReturnValue(usageResponse(66))

    const result = plugin.probe(ctx)

    expect(result).not.toHaveProperty("account")
  })

  it("discovers sibling .claude folders while skipping the active directory", () => {
    const ctx = makeCtx()
    ctx.host.fs.writeText("~/.claude/.credentials.json", "{}")
    ctx.host.fs.writeText("~/.claude-work/.credentials.json", "{}")
    ctx.host.fs.writeText("~/.claude-empty/notes.txt", "no credentials here")

    expect(plugin.discoverAccounts(ctx)).toEqual([
      { configDir: "~/.claude-work", label: ".claude-work" },
    ])

    const activeCtx = makeCtx()
    activeCtx.host.env.get.mockImplementation((name) =>
      name === "CLAUDE_CONFIG_DIR" ? "~/.claude-work" : null
    )
    activeCtx.host.fs.writeText("~/.claude-work/.credentials.json", "{}")
    expect(plugin.discoverAccounts(activeCtx)).toEqual([])
  })

  it("captures the current default login with credentials JSON and identity", () => {
    const ctx = makeCtx()
    const token = makeJwt({ sub: "user-789", email: "bob@example.com" })
    ctx.host.fs.writeText(
      "~/.claude/.credentials.json",
      JSON.stringify({
        claudeAiOauth: {
          accessToken: token,
          subscriptionType: "max",
          expiresAt: Date.now() + 3600000,
        },
      })
    )
    // capture_account always targets the default login, not an extra account.
    ctx.account = {
      id: "claude:dddddddd",
      providerId: "claude",
      kind: "folder",
      configDir: "/nonexistent",
    }

    const captured = plugin.captureAccount(ctx)

    const parsed = JSON.parse(captured.credentials)
    expect(parsed.claudeAiOauth.accessToken).toBe(token)
    expect(parsed.claudeAiOauth.subscriptionType).toBe("max")
    expect(captured.account).toEqual({
      key: "user-789",
      email: "bob@example.com",
    })
  })

  it("captureAccount throws when no login is stored", () => {
    const ctx = makeCtx()
    expect(() => plugin.captureAccount(ctx)).toThrow(
      "No stored Claude login to save. Sign in with Claude first."
    )
  })

  it("captureAccount builds minimal credentials from an env-only token", () => {
    const ctx = makeCtx()
    const token = makeJwt({ sub: "env-user" })
    ctx.host.env.get.mockImplementation((name) =>
      name === "CLAUDE_CODE_OAUTH_TOKEN" ? token : null
    )

    const captured = plugin.captureAccount(ctx)

    expect(JSON.parse(captured.credentials)).toEqual({
      claudeAiOauth: { accessToken: token },
    })
    expect(captured.account).toEqual({ key: "env-user" })
  })
})
