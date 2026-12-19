import { renderHook, act } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { useProbeState } from "@/hooks/app/use-probe-state"

describe("useProbeState", () => {
  it("discards the old balance when credentials change, including when the next probe fails", () => {
    const { result } = renderHook(() => useProbeState({}))
    act(() => result.current.handleProbeResult({
      providerId: "openrouter", displayName: "OpenRouter", iconUrl: "",
      lines: [{ type: "text", label: "Account balance", value: "$50.00" }],
    }))
    expect(result.current.pluginStates.openrouter.data).not.toBeNull()
    act(() => result.current.setLoadingForPlugins(["openrouter"], true))
    act(() => result.current.handleProbeResult({
      providerId: "openrouter", displayName: "OpenRouter", iconUrl: "",
      lines: [{ type: "badge", label: "Error", text: "API key required" }],
    }))
    expect(result.current.pluginStates.openrouter.data).toBeNull()
    expect(result.current.pluginStates.openrouter.lastUpdatedAt).toBeNull()
    expect(result.current.pluginStates.openrouter.error).toBe("API key required")
  })

  it("updates pluginStatesRef synchronously when marking plugins loading", () => {
    const { result } = renderHook(() => useProbeState({}))

    let loadingImmediatelyAfterSet: boolean | undefined
    act(() => {
      result.current.setLoadingForPlugins(["codex"])
      loadingImmediatelyAfterSet =
        result.current.pluginStatesRef.current.codex?.loading
    })

    expect(loadingImmediatelyAfterSet).toBe(true)
    expect(result.current.pluginStates.codex?.loading).toBe(true)
  })
})

describe("useProbeState accounts", () => {
  it("keys extra account outputs by accountId and hydrates cached accounts", () => {
    const { result } = renderHook(() => useProbeState({}))

    act(() => {
      result.current.hydrateFromCache([
        {
          providerId: "claude",
          displayName: "Claude",
          plan: "Pro",
          lines: [{ type: "text", label: "Session", value: "40%" }],
          fetchedAt: "2026-12-19T00:00:00.000Z",
          accountId: "claude:abcd1234",
          accountLabel: "Work",
          accountIdentity: { key: "claude-work", email: "work@example.com" },
        },
      ])
    })

    expect(result.current.pluginStates.claude).toBeUndefined()
    expect(result.current.pluginStates["claude:abcd1234"]?.data).toEqual(
      expect.objectContaining({
        providerId: "claude",
        accountId: "claude:abcd1234",
        accountLabel: "Work",
        accountIdentity: { key: "claude-work", email: "work@example.com" },
      })
    )

    act(() =>
      result.current.handleProbeResult({
        providerId: "claude",
        displayName: "Claude",
        iconUrl: "",
        lines: [{ type: "text", label: "Session", value: "50%" }],
        accountId: "claude:abcd1234",
        accountLabel: "Work",
      })
    )

    expect(result.current.pluginStates["claude:abcd1234"]?.data).toEqual(
      expect.objectContaining({
        accountId: "claude:abcd1234",
        accountLabel: "Work",
      })
    )
    expect(result.current.pluginStates.claude).toBeUndefined()
  })
})
