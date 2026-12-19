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

const usageResponse = (utilization) => ({
  status: 200,
  bodyText: JSON.stringify({
    five_hour: { utilization, resets_at: null },
  }),
})

const profileResponse = (body) => ({
  status: 200,
  bodyText: JSON.stringify(body),
})

const PROFILE_FIXTURE = {
  account: { uuid: "account-uuid-1", email: "alice@example.com" },
  organization: { uuid: "org-uuid-1", name: "Acme" },
}

const PROFILE_IDENTITY = {
  key: "account-uuid-1:org-uuid-1",
  email: "alice@example.com",
  organization: "Acme",
}

function writeDefaultCreds(ctx, oauth, extras) {
  ctx.host.fs.writeText(
    "~/.claude/.credentials.json",
    JSON.stringify(Object.assign({ claudeAiOauth: oauth }, extras || {}))
  )
}

function installAccountsHost(ctx, opts = {}) {
  const cache = opts.cache || new Map()
  const writeSecret = opts.writeSecret || vi.fn()
  const accounts = {
    readSecret: vi.fn(),
    writeSecret,
    getCachedIdentity: vi.fn((key) => opts.cachedIdentity || cache.get(key) || null),
    cacheIdentity: vi.fn((key, identity) => {
      cache.set(key, identity)
    }),
  }
  ctx.host.accounts = accounts
  return { accounts, writeSecret, cache }
}

function mockClaudeHttp(ctx, opts = {}) {
  const usage = opts.usage === undefined ? 10 : opts.usage
  const profile = opts.profile || PROFILE_FIXTURE
  ctx.host.http.request.mockImplementation((request) => {
    const url = String((request && request.url) || "")
    if (url.includes("/api/oauth/profile")) {
      return typeof profile === "function" ? profile(request) : profileResponse(profile)
    }
    if (url.includes("/api/oauth/usage")) {
      return typeof usage === "function" ? usage(request) : usageResponse(usage)
    }
    if (url.includes("/oauth/token")) {
      if (typeof opts.onRefresh === "function") return opts.onRefresh(request)
      throw new Error("unexpected refresh request")
    }
    throw new Error("unexpected request: " + url)
  })
}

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
    // Vault probes compare against the live default login before deciding whether
    // the saved copy is safe to probe independently.
    expect(vaultCtx.host.keychain.readGenericPasswordForCurrentUser).toHaveBeenCalled()
    expect(vaultCtx.host.fs.writeText).not.toHaveBeenCalled()
    expect(vaultCtx.host.keychain.writeGenericPassword).not.toHaveBeenCalled()
  })

  it("writes refreshed vault credentials through host.accounts.writeSecret as compact JSON", () => {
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
        mcpOAuth: { secret: "must-not-be-copied" },
      }),
    }
    const { writeSecret } = installAccountsHost(ctx, {
      cachedIdentity: { key: "vault-account:org" },
    })
    mockClaudeHttp(ctx, {
      usage: (request) => {
        if (request.headers.Authorization !== "Bearer new-vault-token") {
          throw new Error("unexpected auth: " + request.headers.Authorization)
        }
        return usageResponse(33)
      },
      onRefresh: () => ({
        status: 200,
        bodyText: JSON.stringify({
          access_token: "new-vault-token",
          refresh_token: "new-refresh",
          expires_in: 3600,
        }),
      }),
    })

    const result = plugin.probe(ctx)

    expect(result.lines.find((l) => l.label === "Session").used).toBe(33)
    expect(writeSecret).toHaveBeenCalledTimes(1)
    expect(writeSecret).toHaveBeenCalledWith("claude:aaaaaaaa", expect.any(String))
    const saved = JSON.parse(writeSecret.mock.calls[0][1])
    expect(Object.keys(saved)).toEqual(["claudeAiOauth"])
    expect(saved.claudeAiOauth.accessToken).toBe("new-vault-token")
    expect(saved.claudeAiOauth.refreshToken).toBe("new-refresh")
    expect(saved.mcpOAuth).toBeUndefined()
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

  it("retries once when saving refreshed vault credentials fails then succeeds", () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "claude:retry-ok",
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
    let writeAttempts = 0
    const writeSecret = vi.fn(() => {
      writeAttempts += 1
      if (writeAttempts === 1) throw new Error("transient failure")
    })
    installAccountsHost(ctx, {
      writeSecret,
      cachedIdentity: { key: "retry:org" },
    })
    mockClaudeHttp(ctx, {
      usage: (request) => {
        if (request.headers.Authorization !== "Bearer new-vault-token") {
          throw new Error("unexpected auth: " + request.headers.Authorization)
        }
        return usageResponse(35)
      },
      onRefresh: () => ({
        status: 200,
        bodyText: JSON.stringify({
          access_token: "new-vault-token",
          refresh_token: "new-refresh",
          expires_in: 3600,
        }),
      }),
    })

    const result = plugin.probe(ctx)

    expect(result.lines.find((l) => l.label === "Session").used).toBe(35)
    expect(writeSecret).toHaveBeenCalledTimes(2)
  })

  it("throws after one retry when refreshed vault credentials cannot be written", () => {
    const ctx = makeCtx()
    const oldText = JSON.stringify({
      claudeAiOauth: {
        accessToken: "old-vault-token",
        refreshToken: "old-refresh",
        expiresAt: 1,
      },
    })
    ctx.account = {
      id: "claude:failwrite",
      providerId: "claude",
      kind: "vault",
      credentialsText: oldText,
    }
    const writeSecret = vi.fn(() => {
      throw new Error("vault unavailable")
    })
    installAccountsHost(ctx, {
      writeSecret,
      cachedIdentity: { key: "failwrite:org" },
    })
    mockClaudeHttp(ctx, {
      onRefresh: () => ({
        status: 200,
        bodyText: JSON.stringify({
          access_token: "new-vault-token",
          refresh_token: "new-refresh",
          expires_in: 3600,
        }),
      }),
    })

    expect(() => plugin.probe(ctx)).toThrow("Saved login could not be updated, save it again")
    expect(writeSecret).toHaveBeenCalledTimes(2)
    expect(writeSecret.mock.calls[0][0]).toBe("claude:failwrite")
    expect(writeSecret.mock.calls[1][1]).toBe(writeSecret.mock.calls[0][1])
    const attempted = JSON.parse(writeSecret.mock.calls[0][1])
    expect(attempted.claudeAiOauth.accessToken).toBe("new-vault-token")
    expect(ctx.account.credentialsText).toBe(oldText)
  })

  it("tells the user to save again when a vault refresh token conflicts", () => {
    const errorBodies = [
      { error: "invalid_grant", error_description: "refresh_token_reused" },
      { error: "refresh_token_reused" },
    ]
    for (const errorBody of errorBodies) {
      plugin._resetState()
      const ctx = makeCtx()
      ctx.account = {
        id: "claude:conflict",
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
      const { writeSecret } = installAccountsHost(ctx, {
        cachedIdentity: { key: "conflict:org" },
      })
      mockClaudeHttp(ctx, {
        onRefresh: () => ({
          status: 400,
          bodyText: JSON.stringify(errorBody),
        }),
      })

      expect(() => plugin.probe(ctx)).toThrow(
        "Saved Claude login is out of date. Save the current Claude login again."
      )
      expect(writeSecret).not.toHaveBeenCalled()
    }
  })

  it("uses live credentials for a vault matching the default and syncs compact creds back", () => {
    const ctx = makeCtx()
    writeDefaultCreds(
      ctx,
      {
        accessToken: "live-token",
        refreshToken: "live-refresh",
        expiresAt: Date.now() + 3600000,
        subscriptionType: "max",
      },
      { mcpOAuth: { secret: "live-mcp" } }
    )
    ctx.host.fs.writeText.mockClear()
    ctx.account = {
      id: "claude:match-live",
      providerId: "claude",
      kind: "vault",
      label: "Work",
      matchesDefault: true,
      identity: PROFILE_IDENTITY,
      credentialsText: JSON.stringify({
        claudeAiOauth: {
          accessToken: "vault-only-token",
          refreshToken: "vault-only-refresh",
          expiresAt: Date.now() + 3600000,
          subscriptionType: "pro",
        },
        mcpOAuth: { secret: "vault-mcp" },
      }),
    }
    const { writeSecret } = installAccountsHost(ctx, {
      cachedIdentity: PROFILE_IDENTITY,
    })
    mockClaudeHttp(ctx, {
      usage: (request) => {
        if (request.headers.Authorization !== "Bearer live-token") {
          throw new Error("unexpected auth: " + request.headers.Authorization)
        }
        return usageResponse(77)
      },
    })

    const result = plugin.probe(ctx)

    expect(result.plan).toBe("Max")
    expect(result.lines.find((l) => l.label === "Session").used).toBe(77)
    expect(ctx.host.fs.writeText).not.toHaveBeenCalled()
    expect(writeSecret).toHaveBeenCalledTimes(1)
    expect(writeSecret.mock.calls[0][0]).toBe("claude:match-live")
    const compact = JSON.parse(writeSecret.mock.calls[0][1])
    expect(Object.keys(compact)).toEqual(["claudeAiOauth"])
    expect(compact.claudeAiOauth.accessToken).toBe("live-token")
    expect(compact.claudeAiOauth.refreshToken).toBe("live-refresh")
    expect(compact.claudeAiOauth.subscriptionType).toBe("max")
    expect(compact.mcpOAuth).toBeUndefined()
  })

  it("refreshes the live default source for a matching vault and never refreshes the vault copy", () => {
    const ctx = makeCtx()
    writeDefaultCreds(
      ctx,
      {
        accessToken: "old-live-token",
        refreshToken: "shared-refresh",
        expiresAt: 1,
        subscriptionType: "pro",
      },
      { mcpOAuth: { secret: "live-only" } }
    )
    ctx.host.fs.writeText.mockClear()
    ctx.account = {
      id: "claude:match-equal",
      providerId: "claude",
      kind: "vault",
      matchesDefault: false,
      identity: PROFILE_IDENTITY,
      credentialsText: JSON.stringify({
        claudeAiOauth: {
          accessToken: "vault-old-token",
          refreshToken: "shared-refresh",
          expiresAt: 100,
          subscriptionType: "pro",
        },
      }),
    }
    const { writeSecret } = installAccountsHost(ctx, {
      cachedIdentity: PROFILE_IDENTITY,
    })
    let refreshBody = null
    mockClaudeHttp(ctx, {
      onRefresh: (request) => {
        refreshBody = JSON.parse(request.bodyText)
        return {
          status: 200,
          bodyText: JSON.stringify({
            access_token: "new-live-token",
            refresh_token: "rotated-refresh",
            expires_in: 3600,
          }),
        }
      },
      usage: (request) => {
        if (request.headers.Authorization !== "Bearer new-live-token") {
          throw new Error("unexpected auth: " + request.headers.Authorization)
        }
        return usageResponse(55)
      },
    })

    const result = plugin.probe(ctx)

    expect(refreshBody.refresh_token).toBe("shared-refresh")
    expect(result.lines.find((l) => l.label === "Session").used).toBe(55)
    expect(ctx.host.fs.writeText).toHaveBeenCalledTimes(1)
    expect(ctx.host.fs.writeText.mock.calls[0][0]).toBe("~/.claude/.credentials.json")
    const savedLive = JSON.parse(ctx.host.fs.writeText.mock.calls[0][1])
    expect(savedLive.claudeAiOauth.accessToken).toBe("new-live-token")
    expect(savedLive.claudeAiOauth.refreshToken).toBe("rotated-refresh")
    expect(savedLive.mcpOAuth).toEqual({ secret: "live-only" })
    expect(writeSecret).toHaveBeenCalledTimes(1)
    expect(writeSecret.mock.calls[0][0]).toBe("claude:match-equal")
    const compact = JSON.parse(writeSecret.mock.calls[0][1])
    expect(Object.keys(compact)).toEqual(["claudeAiOauth"])
    expect(compact.claudeAiOauth.accessToken).toBe("new-live-token")
    expect(compact.claudeAiOauth.refreshToken).toBe("rotated-refresh")
  })

  it("refuses to refresh a matching vault when live credentials are missing", () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "claude:match-nolive",
      providerId: "claude",
      kind: "vault",
      matchesDefault: true,
      credentialsText: JSON.stringify({
        claudeAiOauth: {
          accessToken: "vault-token",
          refreshToken: "vault-refresh",
          expiresAt: 1,
        },
      }),
    }
    const { writeSecret } = installAccountsHost(ctx, {
      cachedIdentity: PROFILE_IDENTITY,
    })
    let refreshRequests = 0
    mockClaudeHttp(ctx, {
      onRefresh: () => {
        refreshRequests += 1
        return usageResponse(1)
      },
    })

    expect(() => plugin.probe(ctx)).toThrow("Switch to this login to refresh")
    expect(refreshRequests).toBe(0)
    expect(writeSecret).not.toHaveBeenCalled()
  })

  it("refuses to refresh a matching vault after a 401 when live credentials are missing", () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "claude:match-401",
      providerId: "claude",
      kind: "vault",
      matchesDefault: true,
      credentialsText: JSON.stringify({
        claudeAiOauth: {
          accessToken: "vault-token",
          refreshToken: "vault-refresh",
          expiresAt: Date.now() + 3600000,
        },
      }),
    }
    const { writeSecret } = installAccountsHost(ctx, {
      cachedIdentity: PROFILE_IDENTITY,
    })
    let refreshRequests = 0
    let usageRequests = 0
    mockClaudeHttp(ctx, {
      usage: () => {
        usageRequests += 1
        return { status: 401, bodyText: "" }
      },
      onRefresh: () => {
        refreshRequests += 1
        return usageResponse(1)
      },
    })

    expect(() => plugin.probe(ctx)).toThrow("Switch to this login to refresh")
    expect(refreshRequests).toBe(0)
    expect(usageRequests).toBe(1)
    expect(writeSecret).not.toHaveBeenCalled()
  })

  it("warns but still returns usage when syncing matching vault credentials fails", () => {
    const ctx = makeCtx()
    writeDefaultCreds(ctx, {
      accessToken: "live-token",
      refreshToken: "live-refresh",
      expiresAt: Date.now() + 3600000,
      subscriptionType: "pro",
    })
    ctx.host.fs.writeText.mockClear()
    ctx.account = {
      id: "claude:sync-fail",
      providerId: "claude",
      kind: "vault",
      matchesDefault: true,
      identity: PROFILE_IDENTITY,
      credentialsText: JSON.stringify({
        claudeAiOauth: { accessToken: "live-token", expiresAt: Date.now() + 3600000 },
      }),
    }
    installAccountsHost(ctx, {
      cachedIdentity: PROFILE_IDENTITY,
      writeSecret: vi.fn(() => {
        throw new Error("vault locked")
      }),
    })
    mockClaudeHttp(ctx, { usage: 42 })

    const result = plugin.probe(ctx)

    expect(result.lines.find((l) => l.label === "Session").used).toBe(42)
    expect(ctx.host.log.warn).toHaveBeenCalledWith(
      expect.stringContaining("failed to update saved Claude login")
    )
  })

  it("requests the oauth profile API for opaque tokens and combines ids", () => {
    const ctx = makeCtx()
    const { accounts } = installAccountsHost(ctx)
    const token = "sk-ant-oat01-opaque-token"
    writeDefaultCreds(ctx, {
      accessToken: token,
      subscriptionType: "pro",
      expiresAt: Date.now() + 3600000,
    })
    mockClaudeHttp(ctx)

    const result = plugin.probe(ctx)

    expect(result.account).toEqual(PROFILE_IDENTITY)
    expect(ctx.host.http.request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        url: "https://api.anthropic.com/api/oauth/profile",
        headers: expect.objectContaining({
          Authorization: "Bearer " + token,
          Accept: "application/json",
          "anthropic-beta": "oauth-2025-04-20",
          "User-Agent": "claude-code/2.1.69",
        }),
      })
    )
    expect(accounts.getCachedIdentity).toHaveBeenCalledTimes(1)
    expect(accounts.cacheIdentity).toHaveBeenCalledTimes(1)
    expect(accounts.cacheIdentity).toHaveBeenCalledWith(
      expect.any(String),
      PROFILE_IDENTITY
    )
    expect(accounts.getCachedIdentity.mock.calls[0][0]).toBe(
      accounts.cacheIdentity.mock.calls[0][0]
    )
  })

  it("parses profile id and organization name fallbacks", () => {
    const ctx = makeCtx()
    installAccountsHost(ctx)
    writeDefaultCreds(ctx, {
      accessToken: "opaque-fallback-token",
      expiresAt: Date.now() + 3600000,
    })
    mockClaudeHttp(ctx, {
      profile: {
        account_id: "acct-9",
        organization_id: "org-9",
        email: "carol@example.com",
        organization_name: "Fallback Org",
      },
    })

    const result = plugin.probe(ctx)

    expect(result.account).toEqual({
      key: "acct-9:org-9",
      email: "carol@example.com",
      organization: "Fallback Org",
    })
  })

  it("caches identity per token and requests the profile again for a different token", () => {
    const cache = new Map()
    let profileCalls = 0

    const makeCtxForToken = (token) => {
      const ctx = makeCtx()
      installAccountsHost(ctx, { cache })
      writeDefaultCreds(ctx, {
        accessToken: token,
        expiresAt: Date.now() + 3600000,
      })
      mockClaudeHttp(ctx, {
        profile: (request) => {
          profileCalls += 1
          const suffix = request.headers.Authorization.includes("token-1") ? "1" : "2"
          return profileResponse({
            account: { uuid: "account-" + suffix, email: "user" + suffix + "@example.com" },
            organization: { uuid: "org-1", name: "Acme" },
          })
        },
      })
      return ctx
    }

    const first = plugin.probe(makeCtxForToken("opaque-token-1"))
    expect(profileCalls).toBe(1)
    expect(first.account.key).toBe("account-1:org-1")

    const second = plugin.probe(makeCtxForToken("opaque-token-1"))
    expect(profileCalls).toBe(1)
    expect(second.account.key).toBe("account-1:org-1")

    const third = plugin.probe(makeCtxForToken("opaque-token-2"))
    expect(profileCalls).toBe(2)
    expect(third.account.key).toBe("account-2:org-1")
  })

  it("falls back to stored account identity when profile lookup fails", () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "claude:fallback",
      providerId: "claude",
      kind: "folder",
      configDir: "~/.claude-work",
      identity: {
        key: "stored-account:stored-org",
        email: "stored@example.com",
        organization: "Stored Org",
      },
    }
    ctx.host.fs.writeText(
      "~/.claude-work/.credentials.json",
      JSON.stringify({
        claudeAiOauth: {
          accessToken: "opaque-folder-token",
          expiresAt: Date.now() + 3600000,
        },
      })
    )
    installAccountsHost(ctx)
    mockClaudeHttp(ctx, {
      profile: () => ({ status: 500, bodyText: "" }),
    })

    const result = plugin.probe(ctx)

    expect(result.account).toEqual({
      key: "stored-account:stored-org",
      email: "stored@example.com",
      organization: "Stored Org",
    })
    expect(ctx.host.log.warn).toHaveBeenCalled()
  })

  it("does not add profile identity when host.accounts is absent", () => {
    const ctx = makeCtx()
    writeDefaultCreds(ctx, {
      accessToken: "opaque-token-without-accounts-host",
      subscriptionType: "pro",
      expiresAt: Date.now() + 3600000,
    })
    ctx.host.http.request.mockReturnValue(usageResponse(66))

    const result = plugin.probe(ctx)

    expect(result).not.toHaveProperty("account")
    expect(ctx.host.http.request).toHaveBeenCalledTimes(1)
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

  it("captures the current default login as compact credentials with profile identity", () => {
    const ctx = makeCtx()
    const token = "sk-ant-oat01-capture-token"
    ctx.host.fs.writeText(
      "~/.claude/.credentials.json",
      JSON.stringify({
        claudeAiOauth: {
          accessToken: token,
          refreshToken: "capture-refresh",
          subscriptionType: "max",
          expiresAt: Date.now() + 3600000,
        },
        mcpOAuth: { server: { accessToken: "must-not-be-captured" } },
      })
    )
    // capture_account always targets the default login, not an extra account.
    ctx.account = {
      id: "claude:dddddddd",
      providerId: "claude",
      kind: "folder",
      configDir: "/nonexistent",
    }
    installAccountsHost(ctx)
    ctx.host.http.request.mockReturnValue(profileResponse(PROFILE_FIXTURE))

    const captured = plugin.captureAccount(ctx)

    const parsed = JSON.parse(captured.credentials)
    expect(Object.keys(parsed)).toEqual(["claudeAiOauth"])
    expect(parsed.claudeAiOauth.accessToken).toBe(token)
    expect(parsed.claudeAiOauth.refreshToken).toBe("capture-refresh")
    expect(parsed.claudeAiOauth.subscriptionType).toBe("max")
    expect(parsed.mcpOAuth).toBeUndefined()
    expect(captured.account).toEqual(PROFILE_IDENTITY)
  })

  it("captureAccount throws when no login is stored", () => {
    const ctx = makeCtx()
    expect(() => plugin.captureAccount(ctx)).toThrow(
      "No stored Claude login to save. Sign in with Claude first."
    )
  })

  it("captureAccount builds minimal credentials from an env-only token", () => {
    const ctx = makeCtx()
    const token = "sk-ant-oat01-env-token"
    ctx.host.env.get.mockImplementation((name) =>
      name === "CLAUDE_CODE_OAUTH_TOKEN" ? token : null
    )

    const captured = plugin.captureAccount(ctx)

    expect(JSON.parse(captured.credentials)).toEqual({
      claudeAiOauth: { accessToken: token },
    })
    expect(captured.account).toBeUndefined()
  })

  it("validateCredentials accepts pasted credentials with an access token", () => {
    const ctx = makeCtx()
    expect(
      plugin.validateCredentials(
        ctx,
        JSON.stringify({
          claudeAiOauth: { accessToken: "opaque-token", refreshToken: "refresh" },
          mcpOAuth: { ignored: true },
        })
      )
    ).toBe(true)
  })

  it("validateCredentials rejects malformed credentials and missing access tokens", () => {
    const ctx = makeCtx()
    const invalidInputs = [
      "not json",
      "[]",
      JSON.stringify({}),
      JSON.stringify({ claudeAiOauth: {} }),
      JSON.stringify({ claudeAiOauth: { accessToken: "   " } }),
      JSON.stringify({ claudeAiOauth: { accessToken: 123 } }),
    ]
    for (const text of invalidInputs) {
      expect(() => plugin.validateCredentials(ctx, text)).toThrow(
        "claudeAiOauth.accessToken is required"
      )
    }
  })

  it("exportDefaultCredentials returns compact live default credentials ignoring the selected account", () => {
    const ctx = makeCtx()
    writeDefaultCreds(
      ctx,
      {
        accessToken: "live-default-token",
        refreshToken: "live-default-refresh",
        subscriptionType: "max",
        expiresAt: Date.now() + 3600000,
      },
      { mcpOAuth: { secret: "default-mcp" } }
    )
    ctx.account = {
      id: "claude:export-other",
      providerId: "claude",
      kind: "vault",
      credentialsText: JSON.stringify({
        claudeAiOauth: { accessToken: "vault-token" },
      }),
    }

    const exported = plugin.exportDefaultCredentials(ctx)

    expect(exported).not.toBeNull()
    const parsed = JSON.parse(exported.credentials)
    expect(Object.keys(parsed)).toEqual(["claudeAiOauth"])
    expect(parsed.claudeAiOauth.accessToken).toBe("live-default-token")
    expect(parsed.claudeAiOauth.refreshToken).toBe("live-default-refresh")
    expect(parsed.mcpOAuth).toBeUndefined()
  })

  it("exportDefaultCredentials returns null when no live default login exists", () => {
    const ctx = makeCtx()
    ctx.account = {
      id: "claude:export-none",
      providerId: "claude",
      kind: "vault",
      credentialsText: JSON.stringify({
        claudeAiOauth: { accessToken: "vault-token" },
      }),
    }

    expect(plugin.exportDefaultCredentials(ctx)).toBeNull()
  })
})
