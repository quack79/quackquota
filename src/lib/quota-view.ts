import type {
  BarChartPoint,
  MetricLine,
  PluginMeta,
  PluginOutput,
  ProgressFormat,
} from "@/lib/plugin-types"
import type { GbpQuote } from "@/lib/gbp-rate"
import { formatBalance } from "@/lib/gbp-rate"
import {
  formatResetAbsoluteLabel,
  formatResetRelativeLabel,
  getTimeFormatter,
} from "@/lib/reset-tooltip"
import type {
  BalanceCurrency,
  DisplayMode,
  ResetTimerDisplayMode,
  TimeFormatMode,
} from "@/lib/settings"
import { clamp01, formatCountNumber, formatFixedPrecisionNumber } from "@/lib/utils"

export type ProgressLine = Extract<MetricLine, { type: "progress" }>
export type TextLine = Extract<MetricLine, { type: "text" }>
export type BadgeLine = Extract<MetricLine, { type: "badge" }>
export type BarChartLine = Extract<MetricLine, { type: "barChart" }>

/** Minimal plugin shape used by the view helpers (satisfied by DisplayPluginState). */
export type QuotaPlugin = {
  meta: Pick<PluginMeta, "id" | "name" | "lines"> &
    Partial<Pick<PluginMeta, "primaryCandidates" | "weeklyCandidate">>
  data: PluginOutput | null
  loading: boolean
  error: string | null
  lastUpdatedAt: number | null
}

export type QuotaState =
  | "loading"
  | "normal"
  | "near"
  | "out"
  | "soon"
  | "switch"
  | "auth"
  | "stale"
  | "error"
  | "unavailable"

export type QuotaTone = "normal" | "near" | "out" | "soon" | "warn" | "muted"

export type AllowanceOptions = {
  displayMode: DisplayMode
  resetTimerDisplayMode?: ResetTimerDisplayMode
  timeFormatMode?: TimeFormatMode
  now?: number
  currency?: BalanceCurrency
  gbpQuote?: GbpQuote | null
  preferWeekly?: boolean
}

export type OverviewMetric = {
  state: QuotaState
  tone: QuotaTone
  statusLabel: string
  valueText: string
  windowLabel: string
  trackFraction: number | null
  kind: "progress" | "balance" | "text" | "status"
  lineLabel?: string
  resetText?: string | null
  amountUsd?: number
}

export type WindowPace = {
  elapsedPercent: number
  usedPercent: number
  diffPoints: number
  ahead: boolean
  label: "Above pace" | "On pace"
  detail: string
  help: string
}

export type WindowDetail = {
  label: string
  usedPercent: number
  remainingPercent: number
  valueText: string
  resetText: string | null
  resetMs: number | null
  state: QuotaState
  tone: QuotaTone
  pace: WindowPace | null
}

export const RESETTING_SOON_MS = 15 * 60 * 1000

export const QUOTA_STATE_LABELS: Record<QuotaState, string> = {
  loading: "Loading",
  normal: "Available",
  near: "Near limit",
  out: "Limit reached",
  soon: "Resets soon",
  switch: "Needs switch",
  auth: "Sign-in required",
  stale: "Stale reading",
  error: "Update failed",
  unavailable: "No reading",
}

export const QUOTA_STATE_TONES: Record<QuotaState, QuotaTone> = {
  loading: "normal",
  normal: "normal",
  near: "near",
  out: "out",
  soon: "soon",
  switch: "muted",
  auth: "warn",
  stale: "warn",
  error: "warn",
  unavailable: "warn",
}

export function quotaToneClass(state: QuotaState): string {
  return `qq-tone-${QUOTA_STATE_TONES[state]}`
}

export function quotaTone(state: QuotaState): QuotaTone {
  return QUOTA_STATE_TONES[state]
}

/** States the overview subtitle counts as needing attention. */
export function needsAttention(state: QuotaState): boolean {
  return state === "near" || state === "out" || state === "auth" || state === "stale" || state === "error"
}

export function isSignInError(message: string | null | undefined): boolean {
  if (!message) return false
  return /sign[\s-]?in|log[\s-]?in|not logged|authenticat|unauthori[sz]ed|\b401\b|credential|api key|token (?:expired|missing|invalid)/i.test(
    message
  )
}

function parseTimestamp(iso: string | undefined): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

export function formatClockTime(
  timestampMs: number,
  timeFormatMode: TimeFormatMode = "auto"
): string {
  return getTimeFormatter(timeFormatMode).format(new Date(timestampMs))
}

export function formatBalanceAmount(
  amountUsd: number,
  currency: BalanceCurrency = "USD",
  gbpQuote: GbpQuote | null = null
): string {
  return formatBalance(amountUsd, currency === "GBP" ? gbpQuote : null)
}

function isProgress(line: MetricLine): line is ProgressLine {
  return line.type === "progress"
}

function isText(line: MetricLine): line is TextLine {
  return line.type === "text"
}

function overviewLabels(meta: QuotaPlugin["meta"]): Set<string> {
  return new Set(
    (meta.lines ?? [])
      .filter((line) => line.scope === "overview")
      .map((line) => line.label)
  )
}

function findByLabel<T extends MetricLine>(lines: MetricLine[], label: string, guard: (line: MetricLine) => line is T): T | null {
  const found = lines.find((line) => line.label === label && guard(line))
  return found ? (found as T) : null
}

function isNoUsageDataBadge(line: MetricLine): boolean {
  return line.type === "badge" && /no usage data/i.test(line.text)
}

export const SWITCH_LOGIN_HINT = "Switch to this login to refresh"

export function isSwitchLoginBadge(
  line: MetricLine | null | undefined
): line is BadgeLine {
  return line?.type === "badge" && line.text === SWITCH_LOGIN_HINT
}

export function getSwitchLoginBadge(plugin: QuotaPlugin): BadgeLine | null {
  const lines = plugin.data?.lines ?? []
  return lines.find(isSwitchLoginBadge) ?? null
}

export function getWeeklyProgressLine(plugin: QuotaPlugin): ProgressLine | null {
  const lines = plugin.data?.lines ?? []
  if (lines.length === 0) return null
  const weeklyLabel = plugin.meta.weeklyCandidate ?? "Weekly"
  return findByLabel(lines, weeklyLabel, isProgress)
}

export function getPrimaryProgressLine(
  plugin: QuotaPlugin,
  preferWeekly = false
): { line: ProgressLine; isWeekly: boolean } | null {
  const lines = plugin.data?.lines ?? []
  if (lines.length === 0) return null

  if (preferWeekly) {
    const weekly = getWeeklyProgressLine(plugin)
    if (weekly) return { line: weekly, isWeekly: true }
  }

  const candidates = plugin.meta.primaryCandidates ?? []
  for (const label of candidates) {
    const line = findByLabel(lines, label, isProgress)
    if (line) return { line, isWeekly: false }
  }

  const labels = overviewLabels(plugin.meta)
  const overviewLine = lines.find((line) => isProgress(line) && labels.has(line.label))
  if (overviewLine && isProgress(overviewLine)) return { line: overviewLine, isWeekly: false }

  if (labels.size > 0) return null

  const first = lines.find(isProgress)
  return first ? { line: first, isWeekly: false } : null
}

export function getOverviewTextLine(plugin: QuotaPlugin): MetricLine | null {
  const lines = plugin.data?.lines ?? []
  if (lines.length === 0) return null
  const labels = overviewLabels(plugin.meta)
  const overviewLines = lines.filter((line) => labels.has(line.label))

  const balance = overviewLines.find(
    (line) => isText(line) && typeof line.amountUsd === "number"
  )
  if (balance) return balance
  if (overviewLines.length > 0) return overviewLines[0]

  if (labels.size === 0) {
    const anyBalance = lines.find(
      (line) => isText(line) && typeof line.amountUsd === "number"
    )
    if (anyBalance) return anyBalance
    return lines[0] ?? null
  }

  return lines.find(isNoUsageDataBadge) ?? null
}

export function deriveProgressState(
  remainingPercent: number,
  resetMs: number | null,
  now: number
): QuotaState {
  if (remainingPercent <= 0) return "out"
  if (remainingPercent <= 10) return "near"
  if (resetMs !== null && resetMs >= now && resetMs - now <= RESETTING_SOON_MS) {
    return "soon"
  }
  return "normal"
}

export function formatAllowanceValue(
  used: number,
  limit: number,
  format: ProgressFormat,
  displayMode: DisplayMode
): string {
  const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 0
  const safeUsed =
    safeLimit > 0 && Number.isFinite(used) ? Math.max(0, used) : 0
  const remaining = Math.max(0, safeLimit - safeUsed)
  const shown = displayMode === "used" ? safeUsed : remaining
  const suffix = displayMode === "used" ? "used" : "left"

  if (format.kind === "percent") {
    const percent = safeLimit > 0 ? (shown / safeLimit) * 100 : 0
    return `${Math.round(percent)}% ${suffix}`
  }
  if (format.kind === "dollars") {
    return `$${formatFixedPrecisionNumber(shown)} ${suffix}`
  }
  return `${formatCountNumber(shown)}${format.suffix ? ` ${format.suffix}` : ""} ${suffix}`
}

export function formatResetLabel(
  resetsAt: string | undefined,
  options: { now: number; resetTimerDisplayMode?: ResetTimerDisplayMode; timeFormatMode?: TimeFormatMode }
): string | null {
  if (!resetsAt) return null
  const mode = options.resetTimerDisplayMode ?? "relative"
  if (mode === "absolute") {
    return formatResetAbsoluteLabel(options.now, resetsAt, options.timeFormatMode ?? "auto")
  }
  return formatResetRelativeLabel(options.now, resetsAt)
}

function connectHint(plugin: QuotaPlugin): string {
  if (plugin.meta.id === "openrouter" || plugin.meta.id === "cheaperinference") {
    return `Open ${plugin.meta.name} to add an API key`
  }
  return `Open ${plugin.meta.name} to connect`
}

function baseState(plugin: QuotaPlugin): QuotaState {
  if (plugin.loading && !plugin.data) return "loading"
  if (plugin.error) {
    if (isSignInError(plugin.error)) return "auth"
    return plugin.data ? "stale" : "error"
  }
  if (!plugin.data) return plugin.loading ? "loading" : "unavailable"
  return "normal"
}

export function getOverviewMetric(
  plugin: QuotaPlugin,
  options: AllowanceOptions
): OverviewMetric {
  const now = options.now ?? Date.now()
  const timeFormatMode = options.timeFormatMode ?? "auto"
  const resetTimerDisplayMode = options.resetTimerDisplayMode ?? "relative"
  const state = baseState(plugin)
  const tone = QUOTA_STATE_TONES[state] ?? "normal"

  if (state === "loading") {
    return {
      state,
      tone,
      statusLabel: QUOTA_STATE_LABELS.loading,
      valueText: "…",
      windowLabel: "Loading usage",
      trackFraction: null,
      kind: "status",
    }
  }

  if (state === "auth") {
    return {
      state,
      tone,
      statusLabel: QUOTA_STATE_LABELS.auth,
      valueText: "Sign in",
      windowLabel: connectHint(plugin),
      trackFraction: null,
      kind: "status",
    }
  }

  if (state === "stale" || state === "error" || state === "unavailable") {
    const clock =
      plugin.lastUpdatedAt != null
        ? formatClockTime(plugin.lastUpdatedAt, timeFormatMode)
        : null
    const windowLabel =
      state === "stale" && clock
        ? `Last good reading at ${clock}`
        : state === "error"
          ? "Couldn't update reading"
          : "Awaiting first reading"
    return {
      state,
      tone,
      statusLabel: QUOTA_STATE_LABELS[state],
      valueText: state === "stale" ? "Stale" : "No reading",
      windowLabel,
      trackFraction: null,
      kind: "status",
    }
  }

  const switchBadge = getSwitchLoginBadge(plugin)
  if (switchBadge) {
    return {
      state: "switch",
      tone: "muted",
      statusLabel: QUOTA_STATE_LABELS.switch,
      valueText: "Paused",
      windowLabel: SWITCH_LOGIN_HINT,
      trackFraction: null,
      kind: "status",
    }
  }

  const progress = getPrimaryProgressLine(plugin, options.preferWeekly)
  if (progress) {
    const { line, isWeekly } = progress
    const limit = line.limit
    const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 0
    const used =
      safeLimit > 0 && Number.isFinite(line.used) ? Math.max(0, line.used) : 0
    const usedPercent = safeLimit > 0 ? (used / safeLimit) * 100 : 0
    const remainingPercent =
      safeLimit > 0 ? Math.max(0, 100 - usedPercent) : 0
    const resetMs = parseTimestamp(line.resetsAt)
    const metricState = deriveProgressState(remainingPercent, resetMs, now)
    const resetText = formatResetLabel(line.resetsAt, {
      now,
      resetTimerDisplayMode,
      timeFormatMode,
    })
    const valueText = formatAllowanceValue(used, safeLimit, line.format, options.displayMode)
    const fillFraction = options.displayMode === "used" ? usedPercent / 100 : remainingPercent / 100
    const labelPrefix = isWeekly && line.label !== "Weekly" ? "Weekly · " : ""
    return {
      state: metricState,
      tone: quotaTone(metricState),
      statusLabel: QUOTA_STATE_LABELS[metricState],
      valueText,
      windowLabel: resetText ? `${labelPrefix}${line.label} · ${resetText}` : `${labelPrefix}${line.label}`,
      trackFraction: clamp01(fillFraction),
      kind: "progress",
      lineLabel: line.label,
      resetText,
    }
  }

  const textLine = getOverviewTextLine(plugin)
  if (textLine) {
    if (textLine.type === "badge") {
      if (isNoUsageDataBadge(textLine)) {
        return {
          state: "unavailable",
          tone: QUOTA_STATE_TONES.unavailable,
          statusLabel: QUOTA_STATE_LABELS.unavailable,
          valueText: textLine.text,
          windowLabel: textLine.label,
          trackFraction: null,
          kind: "status",
        }
      }
      return {
        state: "normal",
        tone: "normal",
        statusLabel: QUOTA_STATE_LABELS.normal,
        valueText: textLine.text,
        windowLabel: textLine.label,
        trackFraction: null,
        kind: "text",
        lineLabel: textLine.label,
      }
    }
    if (isText(textLine) && typeof textLine.amountUsd === "number") {
      return {
        state: "normal",
        tone: "normal",
        statusLabel: QUOTA_STATE_LABELS.normal,
        valueText: formatBalanceAmount(
          textLine.amountUsd,
          options.currency ?? "USD",
          options.gbpQuote ?? null
        ),
        windowLabel: textLine.label,
        trackFraction: null,
        kind: "balance",
        lineLabel: textLine.label,
        amountUsd: textLine.amountUsd,
      }
    }
    return {
      state: "normal",
      tone: "normal",
      statusLabel: QUOTA_STATE_LABELS.normal,
      valueText: isText(textLine) ? textLine.value : textLine.label,
      windowLabel: textLine.label,
      trackFraction: null,
      kind: "text",
      lineLabel: textLine.label,
    }
  }

  return {
    state: "unavailable",
    tone: "warn",
    statusLabel: QUOTA_STATE_LABELS.unavailable,
    valueText: "No reading",
    windowLabel: "No metrics reported",
    trackFraction: null,
    kind: "status",
  }
}

export function getWindowDetail(
  line: ProgressLine,
  options: AllowanceOptions
): WindowDetail {
  const now = options.now ?? Date.now()
  const timeFormatMode = options.timeFormatMode ?? "auto"
  const safeLimit = Number.isFinite(line.limit) && line.limit > 0 ? line.limit : 0
  const used =
    safeLimit > 0 && Number.isFinite(line.used) ? Math.max(0, line.used) : 0
  const usedPercent = safeLimit > 0 ? (used / safeLimit) * 100 : 0
  const remainingPercent = safeLimit > 0 ? Math.max(0, 100 - usedPercent) : 0
  const resetMs = parseTimestamp(line.resetsAt)
  const state = deriveProgressState(remainingPercent, resetMs, now)
  const tone = quotaTone(state)
  const valueText = formatAllowanceValue(used, safeLimit, line.format, options.displayMode)
  const resetText = formatResetLabel(line.resetsAt, {
    now,
    resetTimerDisplayMode: options.resetTimerDisplayMode ?? "relative",
    timeFormatMode,
  })

  let pace: WindowPace | null = null
  if (resetMs !== null && line.periodDurationMs && line.periodDurationMs > 0) {
    const elapsedFraction = 1 - (resetMs - now) / line.periodDurationMs
    const elapsedPercent = elapsedFraction * 100
    if (elapsedPercent > 0 && elapsedPercent <= 100) {
      const ahead = usedPercent > elapsedPercent
      const diffPoints = Math.abs(Math.round(usedPercent - elapsedPercent))
      pace = {
        elapsedPercent,
        usedPercent,
        diffPoints,
        ahead,
        label: ahead ? "Above pace" : "On pace",
        detail: `${diffPoints} points ${ahead ? "ahead of" : "under"} even use`,
        help: `Tick marks the share of the window elapsed. Resets ${formatClockTime(resetMs, timeFormatMode)}.`,
      }
    }
  }

  return {
    label: line.label,
    usedPercent,
    remainingPercent,
    valueText,
    resetText,
    resetMs,
    state,
    tone,
    pace,
  }
}

export function getDetailLines(
  plugin: QuotaPlugin,
  excludeLabels: string[] = []
): MetricLine[] {
  const lines = plugin.data?.lines ?? []
  const excluded = new Set(excludeLabels)
  return lines.filter((line) => !excluded.has(line.label))
}

export function getBarChartLines(plugin: QuotaPlugin): BarChartLine[] {
  const lines = plugin.data?.lines ?? []
  return lines.filter((line): line is BarChartLine => line.type === "barChart")
}

export function describeChartPoints(label: string, points: BarChartPoint[]): string {
  const parts = points.map((point) => {
    const value = point.valueLabel ?? formatCountNumber(point.value)
    return `${point.label}: ${value}`
  })
  return `${label}. ${parts.join(", ")}`
}

export function pluginSubtitle(plugin: QuotaPlugin): string {
  const state = baseState(plugin)
  if (state === "stale") return "Cached usage"
  if (state === "auth") return QUOTA_STATE_LABELS.auth
  if (state === "error") return QUOTA_STATE_LABELS.error
  return plugin.data?.plan ?? ""
}
