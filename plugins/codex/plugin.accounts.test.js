import { beforeEach, describe, expect, it, vi } from "vitest"
import { makeCtx } from "../test-helpers.js"

const loadPlugin = async () => {
  await import("./plugin.js")
  return globalThis.__openusage_plugin
}

const makeJwt = (payload) => [
  Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
  Buffer.from(JSON.stringify(payload)).toString("base64url"),
  "signature",
].join(".")

const recentRefresh = () => new Date().toISOString()

const folderAuth = (token, accountId, idToken) => JSON.stringify({
  tokens: {
    access_token: token,
    ...(accountId ? { account_id: accountId } : {}),
    ...(idToken ? { id_token: idToken } : {}),
  },
  last_refresh: recentRefresh(),
})

const usageResponse = (primaryPercent) => ({
  status: 200,
  headers: { "x-codex-primary-used-percent": String(primaryPercent) },
  bodyText: JSON.stringify({}),
})

describe("codex plugin accounts", () => {
  beforeEach(() => {
    delete globalThis.__openusage_plugin
    vi.resetModules()
  })

  it("probes two folder accounts using only their own auth files and identities", async () => {
    const ctxA = makeCtx()
    const ctxB = makeCtx()
    ctxA.host.env.get.mockImplementation((name) => (name === "CODEX_HOME" ? "/tmp/codex-home" : null))
    ctxB.host.env.get.mockImplementation((name) => (name === "CODEX_HOME" ? "/tmp/codex-home" : null))
    const idTokenA = makeJwt({ email: "alice@example.com", sub: "sub-alice", org_name: "Acme" })
    const idTokenB = makeJwt({ email: "bob@example.com", sub: "sub-bob", organization: { name: "Globex" } })
    ctxA.host.fs.writeText("~/.codex-work/auth.json", folderAuth("token-a", "acct-a", idTokenA))
    ctxB.host.fs.writeText("~/.codex-other/auth.json", folderAuth("token-b", "acct-b", idTokenB))
    ctxA.host.fs.writeText("~/.codex/auth.json", folderAuth("default-token", "default-account"))
    ctxB.host.fs.writeText("~/.codex/auth.json", folderAuth("default-token", "default-account"))
    ctxA.host.keychain.readGenericPassword.mockImplementation(() => {
      throw new Error("keychain should not be read for folder accounts")
    })
    ctxB.host.keychain.readGenericPassword.mockImplementation(() => {
      throw new Error("keychain should not be read for folder accounts")
    })
    ctxA.account = {
      id: "codex:aaaaaaaa",
      providerId: "codex",
      kind: "folder",
      configDir: "~/.codex-work",
    }
    ctxB.account = {
      id: "codex:bbbbbbbb",
      providerId: "codex",
      kind: "folder",
      configDir: "~/.codex-other",
    }
    ctxA.host.http.request.mockImplementation((opts) => {
      expect(opts.headers.Authorization).toBe("Bearer token-a")
      expect(opts.headers["ChatGPT-Account-Id"]).toBe("acct-a")
      return usageResponse(11)
    })
    ctxB.host.http.request.mockImplementation((opts) => {
      expect(opts.headers.Authorization).toBe("Bearer token-b")
      expect(opts.headers["ChatGPT-Account-Id"]).toBe("acct-b")
      return usageResponse(22)
    })

    const plugin = await loadPlugin()
    const resultA = plugin.probe(ctxA)
    const resultB = plugin.probe(ctxB)

    expect(resultA.lines.find((line) => line.label === "Session")?.used).toBe(11)
    expect(resultB.lines.find((line) => line.label === "Session")?.used).toBe(22)
    expect(resultA.account).toEqual({
      key: "acct-a",
      email: "alice@example.com",
      organization: "Acme",
    })
    expect(resultB.account).toEqual({
      key: "acct-b",
      email: "bob@example.com",
      organization: "Globex",
    })
    expect(ctxA.host.keychain.readGenericPassword).not.toHaveBeenCalled()
    expect(ctxB.host.keychain.readGenericPassword).not.toHaveBeenCalled()
    expect(ctxA.host.ccusage.query.mock.calls[0][0].homePath).toBe("~/.codex-work")
    expect(ctxB.host.ccusage.query.mock.calls[0][0].homePath).toBe("~/.codex-other")
  })

  it("probes vault auth from credentialsText and persists refresh through host accounts", async () => {
    const ctx = makeCtx()
    const initialIdToken = makeJwt({ email: "initial@example.com", sub: "vault-sub" })
    const refreshedIdToken = makeJwt({ email: "refreshed@example.com", sub: "vault-sub" })
    ctx.account = {
      id: "codex:cccccccc",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: "old-vault-token",
          refresh_token: "vault-refresh",
          account_id: "vault-account",
          id_token: initialIdToken,
        },
        last_refresh: "2000-01-01T00:00:00.000Z",
      }),
    }
    ctx.host.accounts = {
      readSecret: vi.fn(),
      writeSecret: vi.fn(),
    }
    ctx.host.fs.writeText("~/.codex/auth.json", folderAuth("default-token", "default-account"))
    ctx.host.keychain.readGenericPassword.mockImplementation(() => {
      throw new Error("keychain should not be read for vault accounts")
    })
    ctx.host.http.request.mockImplementation((opts) => {
      if (String(opts.url).includes("oauth/token")) {
        expect(String(opts.bodyText)).toContain("refresh_token=vault-refresh")
        return {
          status: 200,
          headers: {},
          bodyText: JSON.stringify({
            access_token: "new-vault-token",
            id_token: refreshedIdToken,
          }),
        }
      }
      expect(opts.headers.Authorization).toBe("Bearer new-vault-token")
      expect(opts.headers["ChatGPT-Account-Id"]).toBe("vault-account")
      return usageResponse(33)
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines.find((line) => line.label === "Session")?.used).toBe(33)
    expect(result.account).toEqual({
      key: "vault-account",
      email: "refreshed@example.com",
    })
    expect(ctx.host.keychain.readGenericPassword).not.toHaveBeenCalled()
    expect(ctx.host.accounts.writeSecret).toHaveBeenCalledTimes(1)
    const [accountId, storedText] = ctx.host.accounts.writeSecret.mock.calls[0]
    expect(accountId).toBe("codex:cccccccc")
    const stored = JSON.parse(storedText)
    expect(stored.tokens.access_token).toBe("new-vault-token")
    expect(stored.tokens.refresh_token).toBe("vault-refresh")
    expect(stored.tokens.id_token).toBe(refreshedIdToken)
    expect(JSON.parse(ctx.host.fs.readText("~/.codex/auth.json")).tokens.access_token).toBe("default-token")
  })

  it("keeps default account behavior unchanged when ctx.account is absent", async () => {
    const ctx = makeCtx()
    ctx.host.fs.writeText("~/.codex/auth.json", folderAuth("default-token", "default-account"))
    ctx.host.keychain.readGenericPassword.mockImplementation(() => {
      throw new Error("keychain should not be read when default file auth works")
    })
    ctx.host.http.request.mockImplementation((opts) => {
      expect(opts.headers.Authorization).toBe("Bearer default-token")
      return usageResponse(44)
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines.find((line) => line.label === "Session")?.used).toBe(44)
    expect(result.account).toEqual({ key: "default-account" })
    expect(ctx.host.keychain.readGenericPassword).not.toHaveBeenCalled()
  })

  it("names extra account identity from id_token email and sub when account_id is absent", async () => {
    const ctx = makeCtx()
    const idToken = makeJwt({ email: "sub-only@example.com", sub: "sub-key" })
    ctx.account = {
      id: "codex:dddddddd",
      providerId: "codex",
      kind: "folder",
      configDir: "~/.codex-work",
    }
    ctx.host.fs.writeText("~/.codex-work/auth.json", folderAuth("folder-token", null, idToken))
    ctx.host.http.request.mockReturnValue(usageResponse(15))

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.account).toEqual({ key: "sub-key", email: "sub-only@example.com" })
  })

  it("falls back to id_token email as account key", async () => {
    const ctx = makeCtx()
    const idToken = makeJwt({ email: "email-only@example.com" })
    ctx.account = {
      id: "codex:eeeeeeee",
      providerId: "codex",
      kind: "folder",
      configDir: "~/.codex-work",
    }
    ctx.host.fs.writeText("~/.codex-work/auth.json", folderAuth("folder-token", null, idToken))
    ctx.host.http.request.mockReturnValue(usageResponse(16))

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.account).toEqual({ key: "email-only@example.com", email: "email-only@example.com" })
  })

  it("rejects guarded reload account switch for extra folder accounts", async () => {
    const ctx = makeCtx()
    const authPath = "~/.codex-work/auth.json"
    const staleAuth = JSON.stringify({
      tokens: {
        access_token: "stale-access",
        refresh_token: "stale-refresh",
        account_id: "account",
      },
      last_refresh: "2000-01-01T00:00:00.000Z",
    })
    ctx.account = {
      id: "codex:ffffffff",
      providerId: "codex",
      kind: "folder",
      configDir: "~/.codex-work",
    }
    ctx.host.fs.writeText(authPath, staleAuth)
    ctx.host.fs.readText = vi.fn()
      .mockReturnValueOnce(staleAuth)
      .mockReturnValue(JSON.stringify({
        tokens: {
          access_token: "other-access",
          refresh_token: "other-refresh",
          account_id: "other-account",
        },
        last_refresh: recentRefresh(),
      }))

    const plugin = await loadPlugin()

    expect(() => plugin.probe(ctx)).toThrow("Token conflict")
    expect(ctx.host.http.request).not.toHaveBeenCalled()
  })

  it("discovers codex account folders while skipping active defaults", async () => {
    const ctx = makeCtx()
    const auth = folderAuth("token", "account")
    ctx.host.fs.writeText("~/.codex/auth.json", auth)
    ctx.host.fs.writeText("~/.codex-work/auth.json", auth)
    ctx.host.fs.writeText("~/.codex-empty/log.txt", "x")
    ctx.host.fs.writeText("~/.config/codex/auth.json", auth)
    ctx.host.fs.writeText("~/.config/codex-work/auth.json", auth)
    ctx.host.fs.writeText("~/.config/other/auth.json", auth)

    const plugin = await loadPlugin()
    const discovered = plugin.discoverAccounts(ctx)

    expect(discovered).toEqual([
      { configDir: "~/.codex-work", label: "codex-work" },
      { configDir: "~/.config/codex-work", label: "codex-work" },
    ])
  })

  it("skips CODEX_HOME during discovery and tolerates listDir failures", async () => {
    const ctx = makeCtx()
    const auth = folderAuth("token", "account")
    ctx.host.env.get.mockImplementation((name) => (name === "CODEX_HOME" ? "~/.codex-work" : null))
    ctx.host.fs.writeText("~/.codex-work/auth.json", auth)
    ctx.host.fs.writeText("~/.config/codex-work/auth.json", auth)

    const plugin = await loadPlugin()
    expect(plugin.discoverAccounts(ctx)).toEqual([
      { configDir: "~/.config/codex-work", label: "codex-work" },
    ])

    ctx.host.fs.listDir = () => {
      throw new Error("permission denied")
    }
    expect(plugin.discoverAccounts(ctx)).toEqual([])
  })

  it("captures the current default login without using extra account context", async () => {
    const ctx = makeCtx()
    const idToken = makeJwt({ email: "capture@example.com", sub: "capture-sub", org_name: "Capture Org" })
    const storedAuth = {
      tokens: {
        access_token: "stored-access",
        refresh_token: "stored-refresh",
        account_id: "stored-account",
        id_token: idToken,
      },
      last_refresh: recentRefresh(),
    }
    ctx.host.fs.writeText("~/.config/codex/auth.json", JSON.stringify(storedAuth))
    ctx.account = {
      id: "codex:11111111",
      providerId: "codex",
      kind: "folder",
      configDir: "~/.codex-other",
    }
    ctx.host.fs.writeText("~/.codex-other/auth.json", folderAuth("other-token", "other-account"))

    const plugin = await loadPlugin()
    const captured = plugin.captureAccount(ctx)

    expect(JSON.parse(captured.credentials)).toEqual(storedAuth)
    expect(captured.account).toEqual({
      key: "stored-account",
      email: "capture@example.com",
      organization: "Capture Org",
    })
  })

  it("captureAccount falls back to keychain and throws when not logged in", async () => {
    const ctx = makeCtx()
    const keychainAuth = { tokens: { access_token: "keychain-token", account_id: "kc-account" } }
    ctx.host.keychain.readGenericPassword.mockReturnValue(JSON.stringify(keychainAuth))

    const plugin = await loadPlugin()
    const captured = plugin.captureAccount(ctx)
    expect(JSON.parse(captured.credentials)).toEqual(keychainAuth)
    expect(captured.account).toEqual({ key: "kc-account" })

    const emptyCtx = makeCtx()
    expect(() => plugin.captureAccount(emptyCtx)).toThrow("Not logged in")
  })
})
