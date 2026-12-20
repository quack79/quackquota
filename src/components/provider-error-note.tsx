import { useState } from "react"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import type { TimeFormatMode } from "@/lib/settings"
import { formatClockTime, isSignInError } from "@/lib/quota-view"
import { formatRefreshCooldown, getRefreshEligibility } from "@/lib/refresh-eligibility"
import { QqButton } from "@/components/qq/qq-button"

export interface ProviderErrorNoteProps {
  plugin: DisplayPluginState
  timeFormatMode?: TimeFormatMode
  now?: number
  onRetry?: (credentialsChanged?: boolean) => void
  onOpenApiKey?: () => void
  refreshCooldownRemainingMs?: number
}

const API_KEY_PROVIDERS: Record<string, true> = {
  openrouter: true,
  cheaperinference: true,
}
const PROVIDER_LINK_LABEL = /dashboard|console|billing|keys/i

function noteBoxClass(toneClass: string): string {
  return `${toneClass} rounded-lg bg-qq-surface px-[10px] py-[9px] text-[12px] text-qq-ink`
}

export function ProviderErrorNote({
  plugin,
  timeFormatMode = "auto",
  now,
  onRetry,
  onOpenApiKey,
  refreshCooldownRemainingMs,
}: ProviderErrorNoteProps) {
  const [feedback, setFeedback] = useState<string | null>(null)

  if (!plugin.error) return null

  const error = plugin.error
  const name = plugin.meta.name
  const isAuth = isSignInError(error)
  const isApiKey = API_KEY_PROVIDERS[plugin.meta.id] === true
  const fallbackEligibility = refreshCooldownRemainingMs === undefined
    ? getRefreshEligibility({
        lastManualRefreshAt: plugin.lastManualRefreshAt,
        now: now ?? Date.now(),
      })
    : null
  const cooldownRemainingMs = refreshCooldownRemainingMs ??
    (fallbackEligibility && !fallbackEligibility.eligible ? fallbackEligibility.remainingMs : 0)
  const cooldownActive = cooldownRemainingMs > 0
  const cooldownLabel = cooldownActive ? formatRefreshCooldown(cooldownRemainingMs) : null
  const retryDisabled = plugin.loading || cooldownActive

  function handleRetry() {
    if (retryDisabled) return
    onRetry?.()
  }

  if (isAuth) {
    const guidance = isApiKey
      ? `QuackQuota couldn't read a saved ${name} API key. Add a key with account read access in the key editor below.`
      : `QuackQuota couldn't find a current ${name} login. Sign in to ${name} on this PC, then check the connection again.`

    function showSteps() {
      if (isApiKey) {
        setFeedback(
          "Paste an API key with account read access into the key editor below, then check the connection again."
        )
        onOpenApiKey?.()
        return
      }
      const hasProviderLink = plugin.meta.links?.some((link) =>
        PROVIDER_LINK_LABEL.test(link.label)
      )
      setFeedback(
        `Open ${name} → Settings → Sign in. Return here and check the connection.${
          hasProviderLink ? " Or use the provider links on this page." : ""
        }`
      )
    }

    function handleCheckConnection() {
      if (retryDisabled) return
      setFeedback(null)
      onRetry?.()
    }

    return (
      <div className="grid gap-3">
        <div className={noteBoxClass("qq-tone-warn")}>
          <strong className="text-[var(--qq-tone)]">Sign-in required</strong>
          <span className="mt-1 block text-[11px] text-qq-muted">{error}</span>
        </div>
        <h3 className="text-[15px] font-[670]">Connect {name}</h3>
        <p className="text-[12px] text-qq-muted">{guidance}</p>
        <div className="flex flex-wrap items-center gap-2">
          {isApiKey ? (
            <QqButton variant="primary" onClick={showSteps}>
              Add API key
            </QqButton>
          ) : (
            <QqButton variant="primary" onClick={showSteps}>
              View sign-in steps
            </QqButton>
          )}
          {onRetry ? (
            <QqButton
              variant="secondary"
              disabled={retryDisabled}
              title={cooldownLabel ?? undefined}
              onClick={handleCheckConnection}
            >
              Check connection
            </QqButton>
          ) : null}
          {cooldownLabel ? (
            <span className="text-[11px] text-qq-muted">{cooldownLabel}</span>
          ) : null}
        </div>
        <p role="status" className="text-[12px] text-qq-ink">
          {feedback}
        </p>
      </div>
    )
  }

  if (plugin.data) {
    const stamp =
      plugin.lastUpdatedAt != null
        ? ` · ${formatClockTime(plugin.lastUpdatedAt, timeFormatMode)}`
        : ""
    return (
      <div className={noteBoxClass("qq-tone-warn")}>
        <strong className="text-[var(--qq-tone)]">Last known reading{stamp}</strong>
        <span className="mt-1 block">
          {error} Remaining allowance and reset may have changed.
        </span>
        {onRetry ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <QqButton
              variant="dim"
              disabled={retryDisabled}
              title={cooldownLabel ?? undefined}
              onClick={handleRetry}
            >
              Retry
            </QqButton>
            {cooldownLabel ? (
              <span className="text-[11px] text-qq-muted">{cooldownLabel}</span>
            ) : null}
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div className={noteBoxClass("qq-tone-warn")}>
      <strong className="text-[var(--qq-tone)]">Couldn't update {name}</strong>
      <span className="mt-1 block">{error}</span>
      {onRetry ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <QqButton
            variant="secondary"
            disabled={retryDisabled}
            title={cooldownLabel ?? undefined}
            onClick={handleRetry}
          >
            Retry
          </QqButton>
          {cooldownLabel ? (
            <span className="text-[11px] text-qq-muted">{cooldownLabel}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
