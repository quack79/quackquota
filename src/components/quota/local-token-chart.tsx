import type { BarChartPoint } from "@/lib/plugin-types"
import { describeChartPoints } from "@/lib/quota-view"
import { cn, formatCountNumber } from "@/lib/utils"

export type LocalTokenChartProps = {
  points: BarChartPoint[]
  now: number
}

function pointValueLabel(point: BarChartPoint): string {
  return point.valueLabel ?? formatCountNumber(point.value)
}

function lastPointIsToday(points: BarChartPoint[], now: number): boolean {
  const lastPoint = points[points.length - 1]
  if (!lastPoint) return false
  if (/today|partial/i.test(lastPoint.label)) return true
  const today = new Date(now)
  const todayLabel = `${today.getMonth() + 1}/${today.getDate()}`
  return lastPoint.label.trim() === todayLabel
}

export function LocalTokenChart({ points, now }: LocalTokenChartProps) {
  if (points.length === 0) return null

  const maxValue = points.reduce(
    (max, point) => (Number.isFinite(point.value) && point.value > max ? point.value : max),
    0
  )
  const description = describeChartPoints("Local token usage", points)
  const dayCount = `${points.length} ${points.length === 1 ? "day" : "days"}`
  const partialToday = lastPointIsToday(points, now)
  const columns = `repeat(${points.length}, minmax(0, 1fr))`

  return (
    <figure className="mt-1 text-[11px] text-qq-muted">
      <figcaption className="mb-1.5 flex flex-wrap justify-between gap-1.5">
        <strong className="text-[13px] text-qq-ink">Local token history</strong>
        <span>
          {dayCount}
          {partialToday ? " · Today is partial" : ""}
        </span>
      </figcaption>
      <div
        role="img"
        aria-label={description}
        className="grid h-[66px] items-end gap-[7px] border-b border-qq-line px-2.5"
        style={{ gridTemplateColumns: columns }}
      >
        {points.map((point, index) => (
          <span
            key={`${point.label}-${index}`}
            title={`${point.label} · ${pointValueLabel(point)}`}
            className={cn(
              "mx-auto block w-[60%] rounded-t-[4px] bg-qq-green",
              index === points.length - 1 && "bg-qq-soon"
            )}
            style={{
              height: `${maxValue > 0 ? (Math.max(0, point.value) / maxValue) * 100 : 0}%`,
            }}
          />
        ))}
      </div>
      <div
        aria-hidden="true"
        className="grid gap-[7px] px-2.5 pt-1 text-center"
        style={{ gridTemplateColumns: columns }}
      >
        {points.map((point, index) => (
          <span key={`${point.label}-${index}`} className="truncate">
            {point.label}
          </span>
        ))}
      </div>
      <details className="mt-2 border-t border-qq-line">
        <summary className="cursor-pointer py-[9px] font-[640]">
          Daily token totals
        </summary>
        <dl className="grid grid-cols-[1fr_auto] items-baseline gap-x-2.5 gap-y-[5px] text-[12px]">
          {points.map((point, index) => (
            <div key={`${point.label}-${index}`} className="contents">
              <dt className="text-qq-muted">{point.label}</dt>
              <dd className="text-right">{pointValueLabel(point)}</dd>
            </div>
          ))}
        </dl>
      </details>
    </figure>
  )
}
