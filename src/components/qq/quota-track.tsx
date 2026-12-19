import { clamp01, cn } from "@/lib/utils"

export function QuotaTrack({
  fraction,
  markerFraction,
  label,
  valueText,
  size = "row",
  animate = false,
  className,
}: {
  /** Filled share of the track, 0..1. */
  fraction: number
  /** Optional marker (share of elapsed period), 0..1. */
  markerFraction?: number | null
  /** When provided the track exposes a progressbar role with this accessible name. */
  label?: string
  valueText?: string
  size?: "row" | "detail"
  animate?: boolean
  className?: string
}) {
  const clamped = clamp01(fraction)
  const marker =
    markerFraction != null && Number.isFinite(markerFraction)
      ? clamp01(markerFraction)
      : null
  const dimension = size === "detail" ? "h-[7px] w-full" : "h-[4px] w-[75px]"
  const a11y = label
    ? {
        role: "progressbar" as const,
        "aria-valuemin": 0,
        "aria-valuemax": 100,
        "aria-valuenow": Math.round(clamped * 100),
        "aria-valuetext": valueText,
        "aria-label": label,
      }
    : { "aria-hidden": true as const }

  return (
    <span
      className={cn(
        "qq-track",
        dimension,
        animate && "qq-track-animate",
        className
      )}
      {...a11y}
    >
      <i className="qq-track-fill" style={{ width: `${clamped * 100}%` }} />
      {marker !== null ? (
        <em
          className="qq-track-marker"
          style={{ left: `${marker * 100}%` }}
        />
      ) : null}
    </span>
  )
}
