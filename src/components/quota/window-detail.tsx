import { QuotaTrack } from "@/components/qq/quota-track"
import {
  formatClockTime,
  quotaToneClass,
  type WindowDetail,
} from "@/lib/quota-view"
import type { TimeFormatMode } from "@/lib/settings"
import { cn } from "@/lib/utils"

export type WindowDetailSectionProps = {
  detail: WindowDetail
  providerName: string
  timeFormatMode?: TimeFormatMode
  onResetTimerDisplayModeToggle?: () => void
}

export function WindowDetailSection({
  detail,
  providerName,
  timeFormatMode = "auto",
  onResetTimerDisplayModeToggle,
}: WindowDetailSectionProps) {
  const usedPercent = Math.round(detail.usedPercent)
  const elapsedPercent = detail.pace ? Math.round(detail.pace.elapsedPercent) : null
  const resetTitle =
    detail.resetMs != null ? formatClockTime(detail.resetMs, timeFormatMode) : undefined

  return (
    <section
      aria-label={`${detail.label} window`}
      className={cn(
        quotaToneClass(detail.state),
        "border-b border-qq-line pb-3 pt-3 first:pt-0.5 last:border-b-0"
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[15px] font-[670]">{detail.label} window</h3>
        <strong className="text-[22px] font-bold leading-[1.24] tracking-[-0.028em] text-[var(--qq-tone)]">
          {detail.valueText}
        </strong>
      </div>
      <QuotaTrack
        fraction={detail.usedPercent / 100}
        markerFraction={detail.pace ? detail.pace.elapsedPercent / 100 : null}
        size="detail"
        animate
        className="my-1.5"
        label={`${providerName} ${detail.label} window`}
        valueText={`${usedPercent}% used`}
      />
      <div className="flex justify-between gap-2 text-[11px] text-qq-muted">
        <span>
          {usedPercent}% used
          {elapsedPercent != null ? ` · ${elapsedPercent}% of time elapsed` : ""}
        </span>
        <span>
          {detail.resetText ? (
            onResetTimerDisplayModeToggle ? (
              <button
                type="button"
                onClick={onResetTimerDisplayModeToggle}
                title={resetTitle}
                className="rounded-[4px] text-qq-muted underline-offset-2 hover:text-qq-ink hover:underline"
              >
                {detail.resetText}
              </button>
            ) : (
              <span title={resetTitle}>{detail.resetText}</span>
            )
          ) : (
            "Reset unavailable"
          )}
        </span>
      </div>
      {detail.pace ? (
        <>
          <p className="mt-1.5 text-[12px] text-[var(--qq-tone)]">
            <strong>{detail.pace.label}</strong> · {detail.pace.detail}
          </p>
          <p className="text-[11px] text-qq-muted">{detail.pace.help}</p>
        </>
      ) : null}
    </section>
  )
}
