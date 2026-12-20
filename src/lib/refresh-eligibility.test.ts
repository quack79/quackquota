import { describe, expect, it } from "vitest"
import { REFRESH_COOLDOWN_MS } from "@/lib/settings"
import {
  formatRefreshCooldown,
  getRefreshCooldownRemainingMs,
  getRefreshEligibility,
} from "@/lib/refresh-eligibility"

describe("refresh eligibility", () => {
  it("reports cooldown remaining time and expires at the boundary", () => {
    const now = 1_000_000_000
    expect(getRefreshCooldownRemainingMs(null, now)).toBe(0)
    expect(getRefreshCooldownRemainingMs(now - REFRESH_COOLDOWN_MS, now)).toBe(0)
    expect(getRefreshCooldownRemainingMs(now - REFRESH_COOLDOWN_MS + 65_000, now)).toBe(65_000)
  })

  it("marks loading and in-flight providers unavailable before cooldown", () => {
    const now = 1_000_000_000
    expect(getRefreshEligibility({ loading: true, now })).toEqual({
      eligible: false,
      reason: "loading",
      remainingMs: 0,
    })
    expect(getRefreshEligibility({ inFlight: true, now })).toEqual({
      eligible: false,
      reason: "in-flight",
      remainingMs: 0,
    })
  })

  it("reports cooldown and allows credential saves to bypass it", () => {
    const now = 1_000_000_000
    const lastManualRefreshAt = now - 30_000
    expect(getRefreshEligibility({ lastManualRefreshAt, now })).toEqual({
      eligible: false,
      reason: "cooldown",
      remainingMs: REFRESH_COOLDOWN_MS - 30_000,
    })
    expect(getRefreshEligibility({ lastManualRefreshAt, now, ignoreCooldown: true })).toEqual({
      eligible: true,
      reason: "ready",
      remainingMs: 0,
    })
  })

  it("formats cooldown as minutes and seconds", () => {
    expect(formatRefreshCooldown(65_000)).toBe("Available in 1m 5s")
    expect(formatRefreshCooldown(30_000)).toBe("Available in 30s")
    expect(formatRefreshCooldown(0)).toBe("Available now")
  })
})
