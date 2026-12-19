import { ProviderDetailContent } from "@/components/quota/provider-detail-content"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import { useNowTicker } from "@/hooks/use-now-ticker"
import type {
  DisplayMode,
  ResetTimerDisplayMode,
  TimeFormatMode,
} from "@/lib/settings"

export interface ProviderDetailPageProps {
  plugin: DisplayPluginState | null
  onRetry?: (credentialsChanged?: boolean) => void
  displayMode: DisplayMode
  resetTimerDisplayMode: ResetTimerDisplayMode
  timeFormatMode?: TimeFormatMode
  onResetTimerDisplayModeToggle?: () => void
  onBack?: () => void
  onOpenSettings?: () => void
}

export function ProviderDetailPage({
  plugin,
  onRetry,
  displayMode,
  resetTimerDisplayMode,
  timeFormatMode = "auto",
  onResetTimerDisplayModeToggle,
  onBack,
  onOpenSettings,
}: ProviderDetailPageProps) {
  const now = useNowTicker({
    intervalMs: 30_000,
    resetKey: plugin?.data,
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
      now={now}
      onRetry={onRetry}
      onBack={onBack}
      onOpenSettings={onOpenSettings}
      displayMode={displayMode}
      resetTimerDisplayMode={resetTimerDisplayMode}
      timeFormatMode={timeFormatMode}
      onResetTimerDisplayModeToggle={onResetTimerDisplayModeToggle}
    />
  )
}
