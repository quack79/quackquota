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
      key: "sub-alice:acct-a",
      email: "alice@example.com",
      organization: "Acme",
    })
    expect(resultB.account).toEqual({
      key: "sub-bob:acct-b",
      email: "bob@example.com",
      organization: "Globex",
    })
    expect(ctxA.host.keychain.readGenericPassword).not.toHaveBeenCalled()
    expect(ctxB.host.keychain.readGenericPassword).not.toHaveBeenCalled()
    expect(ctxA.host.ccusage.query.mock.calls[0][0].homePath).toBe("~/.codex-work")
    expect(ctxB.host.ccusage.query.mock.calls[0][0].homePath).toBe("~/.codex-other")
  })

  it("returns a switch hint for an expired inactive saved login without refreshing", async () => {
    const ctx = makeCtx()
    const expiredAccessToken = makeJwt({ exp: Math.floor(Date.now() / 1000) - 60 })
    ctx.account = {
      id: "codex:cccccccc",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: expiredAccessToken,
          refresh_token: "vault-refresh",
          account_id: "vault-account",
        },
        last_refresh: recentRefresh(),
      }),
      matchesDefault: false,
      identity: {
        key: "vault-sub:vault-account",
        email: "vault@example.com",
      },
    }
    ctx.host.accounts = {
      readSecret: vi.fn(),
      writeSecret: vi.fn(),
    }
    ctx.host.fs.writeText("~/.codex/auth.json", folderAuth("default-token", "default-account"))
    ctx.host.keychain.readGenericPassword.mockImplementation(() => {
      throw new Error("keychain should not be read for vault accounts")
    })
    ctx.host.http.request.mockImplementation(() => {
      throw new Error("unexpected HTTP request")
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines).toEqual([
      { type: "badge", label: "Status", text: "Switch to this login to refresh" },
    ])
    expect(result.account).toEqual({
      key: "vault-sub:vault-account",
      email: "vault@example.com",
    })
    expect(ctx.host.http.request).not.toHaveBeenCalled()
    expect(ctx.host.keychain.readGenericPassword).not.toHaveBeenCalled()
    expect(ctx.host.accounts.writeSecret).not.toHaveBeenCalled()
  })

  it("probes a valid inactive saved login with its saved token without refreshing", async () => {
    const ctx = makeCtx()
    const savedAccessToken = makeJwt({ exp: Math.floor(Date.now() / 1000) + 60 })
    const savedIdToken = makeJwt({ email: "saved@example.com", sub: "saved-sub" })
    ctx.account = {
      id: "codex:cdcdcdcd",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: savedAccessToken,
          refresh_token: "vault-refresh",
          account_id: "vault-account",
          id_token: savedIdToken,
        },
        last_refresh: "2000-01-01T00:00:00.000Z",
      }),
      matchesDefault: false,
    }
    ctx.host.accounts = {
      readSecret: vi.fn(),
      writeSecret: vi.fn(),
    }
    ctx.host.fs.writeText("~/.codex/auth.json", folderAuth("default-token", "default-account"))
    ctx.host.http.request.mockImplementation((opts) => {
      expect(String(opts.url)).not.toContain("oauth/token")
      expect(opts.headers.Authorization).toBe("Bearer " + savedAccessToken)
      expect(opts.headers["ChatGPT-Account-Id"]).toBe("vault-account")
      return usageResponse(33)
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines.find((line) => line.label === "Session")?.used).toBe(33)
    expect(result.account).toEqual({
      key: "saved-sub:vault-account",
      email: "saved@example.com",
    })
    expect(ctx.host.http.request).toHaveBeenCalledTimes(1)
    expect(ctx.host.accounts.writeSecret).not.toHaveBeenCalled()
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
        ignored_token_field: "drop-me",
      },
      last_refresh: recentRefresh(),
      ignored_top_level: "drop-me-too",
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

    expect(JSON.parse(captured.credentials)).toEqual({
      tokens: {
        access_token: "stored-access",
        refresh_token: "stored-refresh",
        account_id: "stored-account",
      },
      last_refresh: storedAuth.last_refresh,
    })
    expect(captured.account).toEqual({
      key: "capture-sub:stored-account",
      email: "capture@example.com",
      organization: "Capture Org",
    })
  })

  it("captureAccount falls back to keychain and throws when not logged in", async () => {
    const ctx = makeCtx()
    const keychainAuth = {
      tokens: {
        access_token: "keychain-token",
        account_id: "kc-account",
        id_token: makeJwt({ email: "keychain@example.com", sub: "kc-sub" }),
      },
      ignored: true,
    }
    ctx.host.keychain.readGenericPassword.mockReturnValue(JSON.stringify(keychainAuth))

    const plugin = await loadPlugin()
    const captured = plugin.captureAccount(ctx)
    expect(JSON.parse(captured.credentials)).toEqual({
      tokens: {
        access_token: "keychain-token",
        account_id: "kc-account",
      },
    })
    expect(captured.account).toEqual({
      key: "kc-sub:kc-account",
      email: "keychain@example.com",
    })

    const emptyCtx = makeCtx()
    expect(() => plugin.captureAccount(emptyCtx)).toThrow("Not logged in")
  })

  it("captureAccount rejects API-key-only auth", async () => {
    const ctx = makeCtx()
    ctx.host.fs.writeText("~/.codex/auth.json", JSON.stringify({ OPENAI_API_KEY: "sk-test" }))

    const plugin = await loadPlugin()
    expect(() => plugin.captureAccount(ctx)).toThrow("Not logged in")
  })

  it("probes a matching vault with live default auth and syncs compact live credentials", async () => {
    const ctx = makeCtx()
    const idToken = makeJwt({ email: "live@example.com", sub: "live-sub", org_name: "Live Org" })
    ctx.account = {
      id: "codex:22222222",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: "old-vault-access",
          refresh_token: "vault-refresh",
          account_id: "vault-account",
        },
        last_refresh: "2000-01-01T00:00:00.000Z",
      }),
      matchesDefault: true,
      identity: { key: "live-sub:live-account", email: "live@example.com", organization: "Live Org" },
    }
    ctx.host.accounts = { readSecret: vi.fn(), writeSecret: vi.fn() }
    ctx.host.fs.writeText("~/.codex/auth.json", JSON.stringify({
      tokens: {
        access_token: "live-old-access",
        refresh_token: "live-refresh",
        account_id: "live-account",
        id_token: idToken,
      },
      last_refresh: "2000-01-01T00:00:00.000Z",
    }))
    ctx.host.http.request.mockImplementation((opts) => {
      if (String(opts.url).includes("oauth/token")) {
        expect(String(opts.bodyText)).toContain("refresh_token=live-refresh")
        expect(String(opts.bodyText)).not.toContain("vault-refresh")
        return {
          status: 200,
          headers: {},
          bodyText: JSON.stringify({
            access_token: "live-new-access",
            refresh_token: "live-new-refresh",
            id_token: idToken,
          }),
        }
      }
      expect(opts.headers.Authorization).toBe("Bearer live-new-access")
      expect(opts.headers["ChatGPT-Account-Id"]).toBe("live-account")
      return usageResponse(28)
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines.find((line) => line.label === "Session")?.used).toBe(28)
    expect(result.account).toEqual({
      key: "live-sub:live-account",
      email: "live@example.com",
      organization: "Live Org",
    })
    const savedLive = JSON.parse(ctx.host.fs.readText("~/.codex/auth.json"))
    expect(savedLive.tokens.access_token).toBe("live-new-access")
    expect(savedLive.tokens.refresh_token).toBe("live-new-refresh")
    expect(savedLive.tokens.id_token).toBe(idToken)
    expect(ctx.host.accounts.writeSecret).toHaveBeenCalledTimes(1)
    const [accountId, storedText] = ctx.host.accounts.writeSecret.mock.calls[0]
    expect(accountId).toBe("codex:22222222")
    const stored = JSON.parse(storedText)
    expect(stored).toEqual({
      tokens: {
        access_token: "live-new-access",
        refresh_token: "live-new-refresh",
        account_id: "live-account",
      },
      last_refresh: expect.any(String),
    })
    expect(stored.tokens.id_token).toBeUndefined()
  })

  it("treats overlapping vault tokens as matching live default without matchesDefault", async () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "codex:88888888",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: "saved-old-token",
          refresh_token: "shared-refresh",
          account_id: "live-account",
        },
        last_refresh: "2000-01-01T00:00:00.000Z",
      }),
    }
    ctx.host.accounts = { readSecret: vi.fn(), writeSecret: vi.fn() }
    const liveLastRefresh = recentRefresh()
    ctx.host.fs.writeText("~/.codex/auth.json", JSON.stringify({
      tokens: {
        access_token: "live-token",
        refresh_token: "shared-refresh",
        account_id: "live-account",
      },
      last_refresh: liveLastRefresh,
    }))
    ctx.host.http.request.mockImplementation((opts) => {
      expect(String(opts.url)).not.toContain("oauth/token")
      expect(opts.headers.Authorization).toBe("Bearer live-token")
      return usageResponse(26)
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines.find((line) => line.label === "Session")?.used).toBe(26)
    expect(ctx.host.http.request).toHaveBeenCalledTimes(1)
    expect(ctx.host.accounts.writeSecret).toHaveBeenCalledTimes(1)
    const stored = JSON.parse(ctx.host.accounts.writeSecret.mock.calls[0][1])
    expect(stored).toEqual({
      tokens: {
        access_token: "live-token",
        refresh_token: "shared-refresh",
        account_id: "live-account",
      },
      last_refresh: liveLastRefresh,
    })
  })

  it("returns a switch hint for a matching vault login when live default auth is missing", async () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "codex:33333333",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: "expired-vault-token",
          refresh_token: "vault-refresh",
          account_id: "vault-account",
        },
        last_refresh: "2000-01-01T00:00:00.000Z",
      }),
      matchesDefault: true,
    }
    ctx.host.accounts = { readSecret: vi.fn(), writeSecret: vi.fn() }

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)
    expect(result.lines).toEqual([
      { type: "badge", label: "Status", text: "Switch to this login to refresh" },
    ])
    expect(ctx.host.http.request).not.toHaveBeenCalled()
    expect(ctx.host.accounts.writeSecret).not.toHaveBeenCalled()
  })

  it("returns a switch hint on usage 401 for a matching vault when live default auth is missing", async () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "codex:44444444",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: "vault-token",
          refresh_token: "vault-refresh",
          account_id: "vault-account",
        },
        last_refresh: recentRefresh(),
      }),
      matchesDefault: true,
    }
    ctx.host.accounts = { readSecret: vi.fn(), writeSecret: vi.fn() }
    ctx.host.http.request.mockImplementation((opts) => {
      expect(String(opts.url)).not.toContain("oauth/token")
      expect(opts.headers.Authorization).toBe("Bearer vault-token")
      return { status: 401, headers: {}, bodyText: "" }
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)
    expect(result.lines).toEqual([
      { type: "badge", label: "Status", text: "Switch to this login to refresh" },
    ])
    expect(ctx.host.http.request).toHaveBeenCalledTimes(1)
    expect(ctx.host.accounts.writeSecret).not.toHaveBeenCalled()
  })

  it("returns a switch hint on usage 401 for a valid inactive saved login", async () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "codex:45454545",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: "saved-vault-token",
          refresh_token: "vault-refresh",
          account_id: "vault-account",
        },
        last_refresh: recentRefresh(),
      }),
      matchesDefault: false,
    }
    ctx.host.accounts = { readSecret: vi.fn(), writeSecret: vi.fn() }
    ctx.host.fs.writeText("~/.codex/auth.json", folderAuth("default-token", "default-account"))
    ctx.host.http.request.mockImplementation((opts) => {
      expect(String(opts.url)).not.toContain("oauth/token")
      expect(opts.headers.Authorization).toBe("Bearer saved-vault-token")
      expect(opts.headers["ChatGPT-Account-Id"]).toBe("vault-account")
      return { status: 401, headers: {}, bodyText: "" }
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)
    expect(result.lines).toEqual([
      { type: "badge", label: "Status", text: "Switch to this login to refresh" },
    ])
    expect(ctx.host.http.request).toHaveBeenCalledTimes(1)
    expect(ctx.host.accounts.writeSecret).not.toHaveBeenCalled()
  })

  it("uses live tokens and syncs compact credentials after a saved login becomes live", async () => {
    const ctx = makeCtx()
    const savedAccessToken = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 })
    ctx.account = {
      id: "codex:abababab",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: savedAccessToken,
          refresh_token: "vault-refresh",
          account_id: "vault-account",
        },
        last_refresh: recentRefresh(),
      }),
      matchesDefault: false,
      identity: {
        key: "saved-sub:vault-account",
        email: "saved@example.com",
      },
    }
    ctx.host.accounts = { readSecret: vi.fn(), writeSecret: vi.fn() }
    ctx.host.http.request.mockImplementation((opts) => {
      expect(String(opts.url)).not.toContain("oauth/token")
      if (opts.headers.Authorization === "Bearer " + savedAccessToken) {
        expect(opts.headers["ChatGPT-Account-Id"]).toBe("vault-account")
        return usageResponse(31)
      }
      expect(opts.headers.Authorization).toBe("Bearer live-token")
      expect(opts.headers["ChatGPT-Account-Id"]).toBe("live-account")
      return usageResponse(32)
    })

    const plugin = await loadPlugin()
    const first = plugin.probe(ctx)
    expect(first.lines.find((line) => line.label === "Session")?.used).toBe(31)
    expect(ctx.host.accounts.writeSecret).not.toHaveBeenCalled()

    const liveLastRefresh = recentRefresh()
    const liveIdToken = makeJwt({ email: "live@example.com", sub: "saved-sub" })
    ctx.host.fs.writeText("~/.codex/auth.json", JSON.stringify({
      tokens: {
        access_token: "live-token",
        refresh_token: "live-refresh",
        account_id: "live-account",
        id_token: liveIdToken,
      },
      last_refresh: liveLastRefresh,
    }))
    ctx.account.matchesDefault = true

    const second = plugin.probe(ctx)
    expect(second.lines.find((line) => line.label === "Session")?.used).toBe(32)
    expect(ctx.host.accounts.writeSecret).toHaveBeenCalledTimes(1)
    const [accountId, storedText] = ctx.host.accounts.writeSecret.mock.calls[0]
    expect(accountId).toBe("codex:abababab")
    expect(JSON.parse(storedText)).toEqual({
      tokens: {
        access_token: "live-token",
        refresh_token: "live-refresh",
        account_id: "live-account",
      },
      last_refresh: liveLastRefresh,
    })
    expect(JSON.parse(storedText).tokens.id_token).toBeUndefined()
  })

  it("uses valid live default auth for a matching vault and ignores sync failures", async () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "codex:12121212",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: "saved-token",
          refresh_token: "saved-refresh",
          account_id: "live-account",
        },
        last_refresh: "2000-01-01T00:00:00.000Z",
      }),
      matchesDefault: true,
    }
    ctx.host.accounts = {
      readSecret: vi.fn(),
      writeSecret: vi.fn(() => {
        throw new Error("vault locked")
      }),
    }
    const liveLastRefresh = recentRefresh()
    ctx.host.fs.writeText("~/.codex/auth.json", JSON.stringify({
      tokens: {
        access_token: "live-token",
        refresh_token: "live-refresh",
        account_id: "live-account",
      },
      last_refresh: liveLastRefresh,
    }))
    ctx.host.http.request.mockImplementation((opts) => {
      expect(String(opts.url)).not.toContain("oauth/token")
      expect(opts.headers.Authorization).toBe("Bearer live-token")
      expect(opts.headers["ChatGPT-Account-Id"]).toBe("live-account")
      return usageResponse(27)
    })

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.lines.find((line) => line.label === "Session")?.used).toBe(27)
    expect(ctx.host.accounts.writeSecret).toHaveBeenCalledTimes(1)
    expect(JSON.parse(ctx.host.accounts.writeSecret.mock.calls[0][1])).toEqual({
      tokens: {
        access_token: "live-token",
        refresh_token: "live-refresh",
        account_id: "live-account",
      },
      last_refresh: liveLastRefresh,
    })
    expect(ctx.host.log.warn).toHaveBeenCalled()
  })

  it("preserves stored vault identity when compact credentials omit id_token", async () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "codex:77777777",
      providerId: "codex",
      kind: "vault",
      credentialsText: JSON.stringify({
        tokens: {
          access_token: "vault-token",
          refresh_token: "vault-refresh",
          account_id: "vault-account",
        },
        last_refresh: recentRefresh(),
      }),
      matchesDefault: false,
      identity: {
        key: "sub-key:vault-account",
        email: "stored@example.com",
        organization: "Stored Org",
      },
    }
    ctx.host.accounts = { readSecret: vi.fn(), writeSecret: vi.fn() }
    ctx.host.http.request.mockReturnValue(usageResponse(21))

    const plugin = await loadPlugin()
    const result = plugin.probe(ctx)

    expect(result.account).toEqual({
      key: "sub-key:vault-account",
      email: "stored@example.com",
      organization: "Stored Org",
    })
  })

  it("validates pasted vault credentials", async () => {
    const ctx = makeCtx()
    const plugin = await loadPlugin()
    expect(
      plugin.validateCredentials(ctx, JSON.stringify({ tokens: { access_token: "token" } }))
    ).toBe(true)
    const invalidInputs = [
      "",
      "{bad",
      JSON.stringify({ tokens: {} }),
      JSON.stringify({ OPENAI_API_KEY: "sk-test" }),
    ]
    for (const input of invalidInputs) {
      expect(() => plugin.validateCredentials(ctx, input)).toThrow(
        "Paste the Codex auth.json contents (tokens.access_token is required)."
      )
    }
  })

  it("exports compact default credentials ignoring extra account context", async () => {
    const ctx = makeCtx()
    const idToken = makeJwt({ email: "live@example.com", sub: "live-sub" })
    ctx.account = {
      id: "codex:99999999",
      providerId: "codex",
      kind: "folder",
      configDir: "~/.codex-work",
    }
    ctx.host.fs.writeText("~/.codex-work/auth.json", folderAuth("folder-token", "folder-account"))
    ctx.host.fs.writeText("~/.codex/auth.json", JSON.stringify({
      tokens: {
        access_token: "live-token",
        refresh_token: "live-refresh",
        account_id: "live-account",
        id_token: idToken,
      },
      last_refresh: "2026-01-02T03:04:05.000Z",
      extra: "drop-me",
    }))

    const plugin = await loadPlugin()
    const exported = plugin.exportDefaultCredentials(ctx)

    expect(exported).toEqual({
      credentials: JSON.stringify({
        tokens: {
          access_token: "live-token",
          refresh_token: "live-refresh",
          account_id: "live-account",
        },
        last_refresh: "2026-01-02T03:04:05.000Z",
      }),
    })
  })

  it("exports keychain default credentials and returns null when absent", async () => {
    const ctx = makeCtx()
    ctx.host.keychain.readGenericPassword.mockReturnValue(JSON.stringify({
      tokens: { access_token: "keychain-token", account_id: "kc-account", id_token: "ignored" },
      extra: true,
    }))
    const plugin = await loadPlugin()
    expect(plugin.exportDefaultCredentials(ctx)).toEqual({
      credentials: JSON.stringify({
        tokens: { access_token: "keychain-token", account_id: "kc-account" },
      }),
    })

    const emptyCtx = makeCtx()
    expect(plugin.exportDefaultCredentials(emptyCtx)).toBeNull()
  })
})
