import { renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { useAppPluginViews } from "@/hooks/app/use-app-plugin-views"
import type { PluginMeta } from "@/lib/plugin-types"
import type { PluginSettings } from "@/lib/settings"

function createPluginMeta(id: string, name: string): PluginMeta {
  return {
    id,
    name,
    iconUrl: `/${id}.svg`,
    brandColor: "#000000",
    lines: [],
    primaryCandidates: [],
  }
}

describe("useAppPluginViews", () => {
  it("derives display plugins from settings order", () => {
    const pluginSettings: PluginSettings = {
      order: ["codex", "cursor"],
      disabled: ["cursor"],
    }

    const pluginsMeta = [
      createPluginMeta("cursor", "Cursor"),
      createPluginMeta("codex", "Codex"),
    ]

    const { result } = renderHook(() =>
      useAppPluginViews({
        activeView: "home",
        setActiveView: vi.fn(),
        pluginSettings,
        pluginsMeta,
        pluginStates: {
          codex: {
            data: null,
            loading: true,
            error: null,
            lastManualRefreshAt: null,
            lastUpdatedAt: null,
          },
        },
      })
    )

    expect(result.current.displayPlugins).toHaveLength(1)
    expect(result.current.displayPlugins[0]?.meta.id).toBe("codex")
    expect(result.current.displayPlugins[0]?.loading).toBe(true)
    expect(result.current.selectedPlugin).toBeNull()
  })

  it.each(["settings", "about", "changelog", "diagnostics", "connection"])(
    "treats %s as a non-plugin view",
    (view) => {
      const setActiveView = vi.fn()
      const { result } = renderHook(() =>
        useAppPluginViews({
          activeView: view,
          setActiveView,
          pluginSettings: { order: ["codex"], disabled: [] },
          pluginsMeta: [createPluginMeta("codex", "Codex")],
          pluginStates: {},
        })
      )

      expect(result.current.selectedPlugin).toBeNull()
      expect(result.current.displayPlugins).toHaveLength(1)
      expect(setActiveView).not.toHaveBeenCalled()
    }
  )

  it("falls back to home when active provider becomes disabled", async () => {
    const setActiveView = vi.fn()
    const pluginSettings: PluginSettings = {
      order: ["codex"],
      disabled: ["codex"],
    }

    renderHook(() =>
      useAppPluginViews({
        activeView: "codex",
        setActiveView,
        pluginSettings,
        pluginsMeta: [createPluginMeta("codex", "Codex")],
        pluginStates: {},
      })
    )

    await waitFor(() => {
      expect(setActiveView).toHaveBeenCalledWith("home")
    })
  })

  it("leaves unknown provider ids alone so the page can show not found", () => {
    const setActiveView = vi.fn()
    const { result } = renderHook(() =>
      useAppPluginViews({
        activeView: "nope",
        setActiveView,
        pluginSettings: { order: ["codex"], disabled: [] },
        pluginsMeta: [createPluginMeta("codex", "Codex")],
        pluginStates: {},
      })
    )

    expect(result.current.selectedPlugin).toBeNull()
    expect(setActiveView).not.toHaveBeenCalled()
  })

  it("does not fall back while plugin settings are still loading", async () => {
    const setActiveView = vi.fn()
    const pluginsMeta = [createPluginMeta("codex", "Codex")]
    const { rerender } = renderHook(
      ({ pluginSettings }: { pluginSettings: PluginSettings | null }) =>
        useAppPluginViews({
          activeView: "codex",
          setActiveView,
          pluginSettings,
          pluginsMeta,
          pluginStates: {},
        }),
      { initialProps: { pluginSettings: null } }
    )

    expect(setActiveView).not.toHaveBeenCalled()

    rerender({
      pluginSettings: {
        order: ["codex"],
        disabled: ["codex"],
      },
    })

    await waitFor(() => {
      expect(setActiveView).toHaveBeenCalledWith("home")
    })
  })

  it("returns selected plugin for active provider view", () => {
    const pluginSettings: PluginSettings = {
      order: ["codex"],
      disabled: [],
    }

    const { result } = renderHook(() =>
      useAppPluginViews({
        activeView: "codex",
        setActiveView: vi.fn(),
        pluginSettings,
        pluginsMeta: [createPluginMeta("codex", "Codex")],
        pluginStates: {},
      })
    )

    expect(result.current.selectedPlugin?.meta.id).toBe("codex")
  })
})

describe("useAppPluginViews accounts", () => {
  const defaultAccount = {
    id: "codex",
    providerId: "codex",
    kind: "default" as const,
    displayLabel: "Current login",
    enabled: true,
  }
  const workAccount = {
    id: "codex:abcd1234",
    providerId: "codex",
    kind: "folder" as const,
    displayLabel: "Work",
    configDir: "C:\\work\\.codex",
    enabled: true,
  }

  it("builds default and extra rows keyed by account id", () => {
    const { result } = renderHook(() =>
      useAppPluginViews({
        activeView: "home",
        setActiveView: vi.fn(),
        pluginSettings: { order: ["codex"], disabled: [] },
        pluginsMeta: [createPluginMeta("codex", "Codex")],
        pluginStates: {
          codex: {
            data: null,
            loading: true,
            error: null,
            lastManualRefreshAt: null,
            lastUpdatedAt: null,
          },
          [workAccount.id]: {
            data: {
              providerId: "codex",
              displayName: "Codex",
              iconUrl: "",
              lines: [],
              accountId: workAccount.id,
              accountLabel: "Work",
            },
            loading: false,
            error: null,
            lastManualRefreshAt: null,
            lastUpdatedAt: 1,
          },
        },
        accounts: [defaultAccount, workAccount],
      })
    )

    expect(result.current.displayPlugins).toHaveLength(2)
    expect(result.current.displayPlugins[0]?.accountKey).toBe("codex")
    expect(result.current.displayPlugins[0]?.account).toEqual(defaultAccount)
    expect(result.current.displayPlugins[1]?.accountKey).toBe(workAccount.id)
    expect(result.current.displayPlugins[1]?.data?.accountLabel).toBe("Work")
  })

  it("hides matching saved accounts and keeps the default row", () => {
    const identity = { key: "acct-1", email: "work@acme.co" }
    const savedAccount = {
      ...workAccount,
      identity,
      matchesDefault: true,
    }
    const { result } = renderHook(() =>
      useAppPluginViews({
        activeView: "home",
        setActiveView: vi.fn(),
        pluginSettings: { order: ["codex"], disabled: [] },
        pluginsMeta: [createPluginMeta("codex", "Codex")],
        pluginStates: {
          codex: {
            data: {
              providerId: "codex",
              displayName: "Codex",
              iconUrl: "",
              lines: [],
              accountIdentity: identity,
            },
            loading: false,
            error: null,
            lastManualRefreshAt: null,
            lastUpdatedAt: 1,
          },
          [savedAccount.id]: {
            data: {
              providerId: "codex",
              displayName: "Codex",
              iconUrl: "",
              lines: [],
              accountId: savedAccount.id,
              accountLabel: "Work",
              accountIdentity: identity,
            },
            loading: false,
            error: null,
            lastManualRefreshAt: null,
            lastUpdatedAt: 1,
          },
        },
        accounts: [defaultAccount, savedAccount],
      })
    )

    expect(result.current.displayPlugins).toHaveLength(1)
    expect(result.current.displayPlugins[0]?.accountKey).toBe("codex")
    expect(result.current.displayPlugins[0]?.account).toEqual(defaultAccount)
  })

  it("never hides the default row based on matching identities alone", () => {
    const identity = { key: "acct-1", email: "work@acme.co" }
    const savedAccount = { ...workAccount, identity }
    const { result } = renderHook(() =>
      useAppPluginViews({
        activeView: "home",
        setActiveView: vi.fn(),
        pluginSettings: { order: ["codex"], disabled: [] },
        pluginsMeta: [createPluginMeta("codex", "Codex")],
        pluginStates: {
          codex: {
            data: {
              providerId: "codex",
              displayName: "Codex",
              iconUrl: "",
              lines: [],
              accountIdentity: identity,
            },
            loading: false,
            error: null,
            lastManualRefreshAt: null,
            lastUpdatedAt: 1,
          },
          [savedAccount.id]: {
            data: {
              providerId: "codex",
              displayName: "Codex",
              iconUrl: "",
              lines: [],
              accountId: savedAccount.id,
              accountLabel: "Work",
              accountIdentity: identity,
            },
            loading: false,
            error: null,
            lastManualRefreshAt: null,
            lastUpdatedAt: 1,
          },
        },
        accounts: [defaultAccount, savedAccount],
      })
    )

    expect(result.current.displayPlugins.map((row) => row.accountKey)).toEqual([
      "codex",
      savedAccount.id,
    ])
  })

  it("selects an extra account by active view and hides disabled extras", () => {
    const { result, rerender } = renderHook(
      ({ activeView, accounts }) =>
        useAppPluginViews({
          activeView,
          setActiveView: vi.fn(),
          pluginSettings: { order: ["codex"], disabled: [] },
          pluginsMeta: [createPluginMeta("codex", "Codex")],
          pluginStates: {},
          accounts,
        }),
      {
        initialProps: {
          activeView: workAccount.id,
          accounts: [defaultAccount, workAccount],
        },
      }
    )

    expect(result.current.selectedPlugin?.accountKey).toBe(workAccount.id)

    rerender({
      activeView: workAccount.id,
      accounts: [defaultAccount, { ...workAccount, enabled: false }],
    })
    expect(result.current.displayPlugins).toHaveLength(1)
    expect(result.current.displayPlugins[0]?.accountKey).toBe("codex")
    expect(result.current.selectedPlugin).toBeNull()
  })

  it("synthesizes a default account when list_accounts has none", () => {
    const { result } = renderHook(() =>
      useAppPluginViews({
        activeView: "codex",
        setActiveView: vi.fn(),
        pluginSettings: { order: ["codex"], disabled: [] },
        pluginsMeta: [createPluginMeta("codex", "Codex")],
        pluginStates: {},
      })
    )

    expect(result.current.displayPlugins).toHaveLength(1)
    expect(result.current.displayPlugins[0]?.account).toEqual({
      id: "codex",
      providerId: "codex",
      kind: "default",
      displayLabel: "Codex",
      enabled: true,
    })
    expect(result.current.selectedPlugin?.accountKey).toBe("codex")
  })
})
