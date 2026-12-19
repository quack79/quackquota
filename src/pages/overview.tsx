import { Onboarding } from "@/components/onboarding"
import { QuotaRow } from "@/components/quota/quota-row"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import type { SettingsPluginState } from "@/hooks/app/use-settings-plugin-list"
import { useNowTicker } from "@/hooks/use-now-ticker"
import { useGbpRate } from "@/lib/gbp-rate"
import {
  getOverviewMetric,
  type OverviewMetric,
  type QuotaState,
} from "@/lib/quota-view"
import { formatResetAbsoluteLabel } from "@/lib/reset-tooltip"
import type {
  DisplayMode,
  ResetTimerDisplayMode,
  TimeFormatMode,
} from "@/lib/settings"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"
import { useAppUiStore } from "@/stores/app-ui-store"
import { cn } from "@/lib/utils"

export interface OverviewPageProps {
  plugins: DisplayPluginState[]
  allPlugins: SettingsPluginState[]
  onSetEnabled: (enabledIds: string[]) => void
  onRetryPlugin?: (pluginId: string) => void
  onSelectProvider: (pluginId: string) => void
  onOpenSettings: () => void
  displayMode: DisplayMode
  resetTimerDisplayMode: ResetTimerDisplayMode
  timeFormatMode?: TimeFormatMode
}

const ATTENTION_WEIGHTS: Record<QuotaState, number> = {
  out: 0,
  near: 1,
  auth: 2,
  stale: 3,
  error: 3,
  soon: 4,
  normal: 5,
  loading: 6,
  unavailable: 6,
}

function resetTitleFor(
  plugin: DisplayPluginState,
  metric: OverviewMetric,
  now: number,
  timeFormatMode: TimeFormatMode
): string | null {
  if (metric.kind !== "progress" || !metric.lineLabel) return null
  const line = plugin.data?.lines.find(
    (candidate) => candidate.type === "progress" && candidate.label === metric.lineLabel
  )
  if (!line || line.type !== "progress" || !line.resetsAt) return null
  return formatResetAbsoluteLabel(now, line.resetsAt, timeFormatMode)
}

export function OverviewPage({
  plugins,
  allPlugins,
  onSetEnabled,
  onSelectProvider,
  displayMode,
  resetTimerDisplayMode,
  timeFormatMode = "auto",
}: OverviewPageProps) {
  const currency = useAppPreferencesStore((state) => state.balanceCurrency)
  const rowDensity = useAppPreferencesStore((state) => state.rowDensity)
  const overviewSort = useAppUiStore((state) => state.overviewSort)
  const { quote } = useGbpRate(currency === "GBP")
  const gbpQuote = currency === "GBP" ? quote : null
  const now = useNowTicker({ intervalMs: 30_000, resetKey: plugins })

  if (plugins.length === 0) {
    return <Onboarding plugins={allPlugins} onSetEnabled={onSetEnabled} />
  }

  const rows = plugins.map((plugin) => ({
    plugin,
    metric: getOverviewMetric(plugin, {
      displayMode,
      resetTimerDisplayMode,
      timeFormatMode,
      now,
      currency,
      gbpQuote,
      preferWeekly: overviewSort === "weekly",
    }),
  }))

  if (overviewSort === "attention") {
    rows.sort(
      (a, b) =>
        ATTENTION_WEIGHTS[a.metric.state] - ATTENTION_WEIGHTS[b.metric.state]
    )
  }

  const compact = rowDensity === "compact"

  return (
    <div>
      <div className="grid grid-cols-[1fr_auto] border-b border-qq-line px-[17px] py-[7px] text-[11px] text-qq-muted">
        <span>Provider</span>
        <span>{displayMode === "used" ? "Used allowance" : "Remaining allowance"}</span>
      </div>
      <div className={cn("px-[7px]", compact && "qq-compact")}>
        {rows.map(({ plugin, metric }) => (
          <QuotaRow
            key={plugin.meta.id}
            plugin={plugin}
            metric={metric}
            compact={compact}
            resetTitle={resetTitleFor(plugin, metric, now, timeFormatMode)}
            onSelect={onSelectProvider}
          />
        ))}
      </div>
    </div>
  )
}
