import { ChevronRight } from "lucide-react"
import { ProviderBrand } from "@/components/qq/provider-brand"
import { QuotaTrack } from "@/components/qq/quota-track"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import {
  getDisplayPluginKey,
  getRowAccountLabel,
  isExtraAccount,
  isFixtureAccount,
} from "@/lib/accounts"
import { quotaToneClass, type OverviewMetric } from "@/lib/quota-view"
import { cn } from "@/lib/utils"

export type QuotaRowProps = {
  plugin: DisplayPluginState
  metric: OverviewMetric
  compact?: boolean
  resetTitle?: string | null
  label?: string
  onSelect: (pluginId: string) => void
}

const ROW_BASE_CLASS =
  "grid w-full grid-cols-[25px_minmax(0,1fr)_118px_12px] items-center gap-[9px] border-b border-qq-line px-2 py-[7px] text-left last:border-b-0 hover:bg-qq-surface focus-visible:bg-qq-surface min-h-[53px]"

export function QuotaRow({
  plugin,
  metric,
  compact = false,
  resetTitle,
  label,
  onSelect,
}: QuotaRowProps) {
  const { name, iconUrl, brandColor } = plugin.meta
  const providerKey = getDisplayPluginKey(plugin)
  const accountLabel = getRowAccountLabel(plugin)
  const displayLabel =
    label ?? (isExtraAccount(plugin) ? accountLabel : name)
  const includeAccountLabel =
    isExtraAccount(plugin) || displayLabel !== name
  const isFixture = isFixtureAccount(plugin)
  const loading = metric.state === "loading"
  const showState = !loading && metric.state !== "normal"

  const labelPrefix = includeAccountLabel
    ? `${name}, ${displayLabel}${isFixture ? ", Test" : ""}, `
    : `${name}, `
  const ariaLabel = loading
    ? `${labelPrefix.replace(/, $/, "")}, Loading usage`
    : `${labelPrefix}${metric.statusLabel}, ${metric.valueText}, ${metric.windowLabel}`

  return (
    <button
      type="button"
      data-quota-provider={providerKey}
      aria-label={ariaLabel}
      title={!loading && resetTitle ? resetTitle : undefined}
      onClick={() => onSelect(providerKey)}
      className={cn(
        ROW_BASE_CLASS,
        quotaToneClass(metric.state),
        compact && "min-h-[42px] py-1"
      )}
    >
      <ProviderBrand iconUrl={iconUrl} brandColor={brandColor} />
      <span className="min-w-0">
        <span className="block text-[13px] font-[650] leading-[1.25]">
          {displayLabel}
          {isFixture ? (
            <span className="ml-1.5 inline-block rounded-[4px] bg-qq-surface px-1 py-0.5 align-middle text-[10px] font-[650] text-qq-muted">
              Test
            </span>
          ) : null}
          {showState ? (
            <span className="ml-1.5 inline-block text-[10px] font-[650] text-[var(--qq-tone)]">
              {metric.statusLabel}
            </span>
          ) : null}
        </span>
        <small className="mt-0.5 block text-[11px] text-qq-muted">
          {loading ? <span role="status">Loading usage</span> : metric.windowLabel}
        </small>
      </span>
      {loading ? (
        <span className="min-w-0 text-right" aria-hidden="true">
          <span className="ml-auto block h-[10px] w-14 animate-pulse rounded bg-qq-line" />
          {!compact ? (
            <span className="ml-auto mt-[5px] block h-[4px] w-[75px] animate-pulse rounded-lg bg-qq-line" />
          ) : null}
        </span>
      ) : (
        <span className="min-w-0 text-right">
          <b className="block text-[13px] font-bold leading-[1.25] text-[var(--qq-tone)]">
            {metric.valueText}
          </b>
          {metric.kind === "progress" &&
          metric.trackFraction != null &&
          !compact ? (
            <QuotaTrack
              fraction={metric.trackFraction}
              size="row"
              className="ml-auto mt-[5px]"
            />
          ) : null}
        </span>
      )}
      <ChevronRight className="h-3 w-3 text-qq-muted" aria-hidden="true" />
    </button>
  )
}
