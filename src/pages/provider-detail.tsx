import { ProviderDetailContent } from "@/components/quota/provider-detail-content"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import { useNowTicker } from "@/hooks/use-now-ticker"
import {
  getRefreshCooldownRemainingMs,
  getRefreshEligibility,
} from "@/lib/refresh-eligibility"
import type {
  DisplayMode,
  ResetTimerDisplayMode,
  TimeFormatMode,
} from "@/lib/settings"

export interface ProviderDetailPageProps {
  plugin: DisplayPluginState | null
  accounts?: DisplayPluginState[]
  onSelectAccount?: (accountKey: string) => void
  onRetry?: (credentialsChanged?: boolean) => void
  displayMode: DisplayMode
  resetTimerDisplayMode: ResetTimerDisplayMode
  timeFormatMode?: TimeFormatMode
  onResetTimerDisplayModeToggle?: () => void
  onBack?: () => void
}

export function ProviderDetailPage({
  plugin,
  accounts,
  onSelectAccount,
  onRetry,
  displayMode,
  resetTimerDisplayMode,
  timeFormatMode = "auto",
  onResetTimerDisplayModeToggle,
  onBack,
}: ProviderDetailPageProps) {
  const now = useNowTicker({
    intervalMs: 30_000,
    resetKey: plugin?.data,
  })
  const renderNow = Date.now()
  const cooldownNow = useNowTicker({
    enabled: getRefreshCooldownRemainingMs(plugin?.lastManualRefreshAt, renderNow) > 0,
    intervalMs: 1_000,
    resetKey: plugin?.lastManualRefreshAt,
  })
  const refreshEligibility = getRefreshEligibility({
    lastManualRefreshAt: plugin?.lastManualRefreshAt,
    now: Math.max(cooldownNow, renderNow),
  })

  if (!plugin) {
    return (
      <div className="py-8 text-center text-muted-foreground">
        Provider not found
      </div>
    )
  }

  return (
    <ProviderDetailContent
      plugin={plugin}
      accounts={accounts}
      onSelectAccount={onSelectAccount}
      now={now}
      onRetry={onRetry}
      onBack={onBack}
      displayMode={displayMode}
      resetTimerDisplayMode={resetTimerDisplayMode}
      timeFormatMode={timeFormatMode}
      onResetTimerDisplayModeToggle={onResetTimerDisplayModeToggle}
      refreshCooldownRemainingMs={refreshEligibility.remainingMs}
    />
  )
}
