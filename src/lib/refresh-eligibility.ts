import { REFRESH_COOLDOWN_MS } from "@/lib/settings"

export type RefreshIneligibleReason = "loading" | "in-flight" | "cooldown"

export type RefreshEligibility =
  | { eligible: true; reason: "ready"; remainingMs: 0 }
  | { eligible: false; reason: RefreshIneligibleReason; remainingMs: number }

export type RefreshEligibilityInput = {
  loading?: boolean
  inFlight?: boolean
  lastManualRefreshAt?: number | null
  now: number
  /** Credential saves bypass the manual-refresh cooldown, matching the refresh hook. */
  ignoreCooldown?: boolean
}

export function getRefreshCooldownRemainingMs(
  lastManualRefreshAt: number | null | undefined,
  now: number
): number {
  if (lastManualRefreshAt == null) return 0
  const remaining = REFRESH_COOLDOWN_MS - (now - lastManualRefreshAt)
  return remaining > 0 ? remaining : 0
}

export function getRefreshEligibility({
  loading = false,
  inFlight = false,
  lastManualRefreshAt = null,
  now,
  ignoreCooldown = false,
}: RefreshEligibilityInput): RefreshEligibility {
  if (loading) return { eligible: false, reason: "loading", remainingMs: 0 }
  if (inFlight) return { eligible: false, reason: "in-flight", remainingMs: 0 }
  const remainingMs = getRefreshCooldownRemainingMs(lastManualRefreshAt, now)
  if (!ignoreCooldown && remainingMs > 0) {
    return { eligible: false, reason: "cooldown", remainingMs }
  }
  return { eligible: true, reason: "ready", remainingMs: 0 }
}

export function formatRefreshCooldown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  if (totalSeconds <= 0) return "Available now"
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? `Available in ${minutes}m ${seconds}s` : `Available in ${seconds}s`
}
