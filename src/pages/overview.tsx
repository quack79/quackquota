import { Onboarding } from "@/components/onboarding"
import { QuotaRow } from "@/components/quota/quota-row"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import type { SettingsPluginState } from "@/hooks/app/use-settings-plugin-list"
import { useNowTicker } from "@/hooks/use-now-ticker"
import {
  getDisplayPluginKey,
  getRowAccountLabel,
  isFixtureAccount,
} from "@/lib/accounts"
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
  switch: 5,
  loading: 6,
  unavailable: 6,
}

const FIXTURE_ATTENTION_WEIGHT = 7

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

type OverviewRow = {
  plugin: DisplayPluginState
  metric: OverviewMetric
  key: string
  providerId: string
}

type OverviewGroup = {
  providerId: string
  providerName: string
  rows: OverviewRow[]
}

function rowAttentionWeight(row: OverviewRow): number {
  return isFixtureAccount(row.plugin)
    ? FIXTURE_ATTENTION_WEIGHT
    : ATTENTION_WEIGHTS[row.metric.state]
}

function groupAccountCountLabel(rows: OverviewRow[]): string {
  const count = rows.filter((row) => !isFixtureAccount(row.plugin)).length
  return `${count} ${count === 1 ? "account" : "accounts"}`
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

  const rows: OverviewRow[] = plugins.map((plugin) => ({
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
    key: getDisplayPluginKey(plugin),
    providerId: plugin.meta.id,
  }))

  const groupMap = new Map<string, OverviewGroup>()
  for (const row of rows) {
    const existing = groupMap.get(row.providerId)
    if (existing) {
      existing.rows.push(row)
    } else {
      groupMap.set(row.providerId, {
        providerId: row.providerId,
        providerName: row.plugin.meta.name,
        rows: [row],
      })
    }
  }
  const groups = Array.from(groupMap.values())

  if (overviewSort === "attention") {
    for (const group of groups) {
      group.rows.sort(
        (a, b) => rowAttentionWeight(a) - rowAttentionWeight(b)
      )
    }
    groups.sort(
      (a, b) =>
        Math.min(...a.rows.map(rowAttentionWeight)) -
        Math.min(...b.rows.map(rowAttentionWeight))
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
        {groups.map((group) =>
          group.rows.length > 1 ? (
            <div
              key={group.providerId}
              className="border-b border-qq-line last:border-b-0"
            >
              <div className="flex items-center justify-between gap-2 px-2 pb-[3px] pt-[7px] text-[11px] leading-[1.3] text-qq-muted">
                <span className="font-[640] text-qq-ink/80">
                  {group.providerName}
                </span>
                <span>{groupAccountCountLabel(group.rows)}</span>
              </div>
              {group.rows.map(({ plugin, metric, key }) => (
                <QuotaRow
                  key={key}
                  plugin={plugin}
                  metric={metric}
                  compact={compact}
                  label={getRowAccountLabel(plugin)}
                  resetTitle={resetTitleFor(plugin, metric, now, timeFormatMode)}
                  onSelect={onSelectProvider}
                />
              ))}
            </div>
          ) : (
            group.rows.map(({ plugin, metric, key }) => (
              <QuotaRow
                key={key}
                plugin={plugin}
                metric={metric}
                compact={compact}
                resetTitle={resetTitleFor(plugin, metric, now, timeFormatMode)}
                onSelect={onSelectProvider}
              />
            ))
          )
        )}
      </div>
    </div>
  )
}
