import { describe, expect, it } from "vitest"
import type { MetricLine } from "@/lib/plugin-types"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import {
  deriveProgressState,
  describeChartPoints,
  formatAllowanceValue,
  formatBalanceAmount,
  formatClockTime,
  getBarChartLines,
  getDetailLines,
  getOverviewMetric,
  getOverviewTextLine,
  getPrimaryProgressLine,
  getSwitchLoginBadge,
  getWindowDetail,
  getWeeklyProgressLine,
  isSignInError,
  needsAttention,
  pluginSubtitle,
  quotaToneClass,
  SWITCH_LOGIN_HINT,
} from "@/lib/quota-view"

const NOW = Date.UTC(2026, 11, 19, 10, 42)
const MIN = 60_000
const HOUR = 60 * MIN

function iso(offsetMs: number): string {
  return new Date(NOW + offsetMs).toISOString()
}

function plugin(overrides: Partial<DisplayPluginState> = {}): DisplayPluginState {
  return {
    meta: {
      id: "codex",
      name: "Codex",
      iconUrl: "/codex.svg",
      brandColor: "#000",
      lines: [],
      primaryCandidates: ["Session", "Weekly"],
      weeklyCandidate: "Weekly",
    },
    data: {
      providerId: "codex",
      displayName: "Codex",
      plan: "Plus",
      lines: [
        {
          type: "progress",
          label: "Session",
          used: 41,
          limit: 100,
          format: { kind: "percent" },
          resetsAt: iso(94 * MIN),
          periodDurationMs: 5 * HOUR,
        },
        {
          type: "progress",
          label: "Weekly",
          used: 28,
          limit: 100,
          format: { kind: "percent" },
          resetsAt: iso(3030 * MIN),
          periodDurationMs: 7 * 24 * HOUR,
        },
      ],
      iconUrl: "",
    },
    loading: false,
    error: null,
    lastManualRefreshAt: null,
    lastUpdatedAt: NOW,
    ...overrides,
  }
}

describe("quota-view helpers", () => {
  it("classifies sign-in errors from plugin messages", () => {
    expect(isSignInError("Please sign in to Cursor")).toBe(true)
    expect(isSignInError("Not logged in")).toBe(true)
    expect(isSignInError("HTTP 401 Unauthorized")).toBe(true)
    expect(isSignInError("Missing API key")).toBe(true)
    expect(isSignInError("Couldn't reach usage service")).toBe(false)
    expect(isSignInError(null)).toBe(false)
  })

  it("derives limit states from remaining percentage and reset window", () => {
    expect(deriveProgressState(0, NOW + HOUR, NOW)).toBe("out")
    expect(deriveProgressState(8, NOW + HOUR, NOW)).toBe("near")
    expect(deriveProgressState(24, NOW + 12 * MIN, NOW)).toBe("soon")
    expect(deriveProgressState(59, NOW + 94 * MIN, NOW)).toBe("normal")
    expect(deriveProgressState(59, null, NOW)).toBe("normal")
    expect(deriveProgressState(24, NOW - MIN, NOW)).toBe("normal")
  })

  it("maps tones and attention states", () => {
    expect(quotaToneClass("near")).toBe("qq-tone-near")
    expect(quotaToneClass("auth")).toBe("qq-tone-warn")
    expect(quotaToneClass("switch")).toBe("qq-tone-muted")
    expect(needsAttention("near")).toBe(true)
    expect(needsAttention("out")).toBe(true)
    expect(needsAttention("auth")).toBe(true)
    expect(needsAttention("stale")).toBe(true)
    expect(needsAttention("soon")).toBe(false)
    expect(needsAttention("switch")).toBe(false)
    expect(needsAttention("normal")).toBe(false)
  })

  it("picks primary and weekly progress lines from data", () => {
    const p = plugin()
    expect(getPrimaryProgressLine(p)?.line.label).toBe("Session")
    expect(getWeeklyProgressLine(p)?.label).toBe("Weekly")
    expect(getPrimaryProgressLine(p, true)?.line.label).toBe("Weekly")

    const reversed = plugin({
      data: {
        ...plugin().data!,
        lines: [
          { type: "text", label: "Note", value: "hello" },
          { type: "progress", label: "Weekly", used: 10, limit: 100, format: { kind: "percent" } },
          { type: "progress", label: "Session", used: 20, limit: 100, format: { kind: "percent" } },
        ],
      },
    })
    expect(getPrimaryProgressLine(reversed)?.line.label).toBe("Session")
    expect(getPrimaryProgressLine(reversed, true)?.line.label).toBe("Weekly")
  })

  it("falls back to overview-scoped progress or first progress line", () => {
    const withScope = plugin({
      meta: {
        ...plugin().meta,
        primaryCandidates: [],
        lines: [{ type: "progress", label: "Monthly", scope: "overview" }],
      },
      data: {
        ...plugin().data!,
        lines: [
          { type: "progress", label: "Detail only", used: 1, limit: 2, format: { kind: "percent" } },
          { type: "progress", label: "Monthly", used: 50, limit: 100, format: { kind: "percent" } },
        ],
      },
    })
    expect(getPrimaryProgressLine(withScope)?.line.label).toBe("Monthly")

    const noScope = plugin({
      meta: { ...plugin().meta, primaryCandidates: [] },
      data: { ...plugin().data!, lines: [{ type: "progress", label: "Anything", used: 1, limit: 2, format: { kind: "percent" } }] },
    })
    expect(getPrimaryProgressLine(noScope)?.line.label).toBe("Anything")
    expect(getPrimaryProgressLine(plugin({ data: null }))).toBeNull()
  })

  it("formats allowance values for remaining and used modes", () => {
    expect(formatAllowanceValue(41, 100, { kind: "percent" }, "left")).toBe("59% left")
    expect(formatAllowanceValue(41, 100, { kind: "percent" }, "used")).toBe("41% used")
    expect(formatAllowanceValue(12.5, 50, { kind: "dollars" }, "left")).toBe("$37.50 left")
    expect(formatAllowanceValue(342, 1000, { kind: "count", suffix: "credits" }, "used")).toBe("342 credits used")
    expect(formatAllowanceValue(200, 0, { kind: "percent" }, "left")).toBe("0% left")
  })

  it("builds the overview metric for a progress row", () => {
    const metric = getOverviewMetric(plugin(), {
      displayMode: "left",
      now: NOW,
      resetTimerDisplayMode: "relative",
      timeFormatMode: "24h",
    })
    expect(metric.state).toBe("normal")
    expect(metric.valueText).toBe("59% left")
    expect(metric.windowLabel).toBe("Session · Resets in 1h 34m")
    expect(metric.trackFraction).toBeCloseTo(0.59)
    expect(metric.resetText).toBe("Resets in 1h 34m")
    expect(metric.statusLabel).toBe("Available")

    const used = getOverviewMetric(plugin(), { displayMode: "used", now: NOW })
    expect(used.valueText).toBe("41% used")
    expect(used.trackFraction).toBeCloseTo(0.41)
  })

  it("shows absolute reset labels when configured", () => {
    const metric = getOverviewMetric(plugin(), {
      displayMode: "left",
      now: NOW,
      resetTimerDisplayMode: "absolute",
      timeFormatMode: "24h",
    })
    expect(metric.resetText).toMatch(/^Resets /)
    expect(metric.windowLabel?.startsWith("Session · Resets ")).toBe(true)
  })

  it("supports weekly mode and near/out/soon states", () => {
    const weekly = getOverviewMetric(plugin(), { displayMode: "left", now: NOW, preferWeekly: true })
    expect(weekly.valueText).toBe("72% left")

    const near = plugin({
      data: {
        ...plugin().data!,
        lines: [{ type: "progress", label: "Session", used: 92, limit: 100, format: { kind: "percent" }, resetsAt: iso(HOUR) }],
      },
    })
    expect(getOverviewMetric(near, { displayMode: "left", now: NOW }).state).toBe("near")

    const out = plugin({
      data: {
        ...plugin().data!,
        lines: [{ type: "progress", label: "Session", used: 100, limit: 100, format: { kind: "percent" } }],
      },
    })
    expect(getOverviewMetric(out, { displayMode: "left", now: NOW })).toMatchObject({
      state: "out",
      valueText: "0% left",
      statusLabel: "Limit reached",
      trackFraction: 0,
    })

    const soon = plugin({
      data: {
        ...plugin().data!,
        lines: [{ type: "progress", label: "Session", used: 76, limit: 100, format: { kind: "percent" }, resetsAt: iso(12 * MIN) }],
      },
    })
    expect(getOverviewMetric(soon, { displayMode: "left", now: NOW }).state).toBe("soon")
  })

  it("returns status metrics for loading, auth, stale, error and unavailable plugins", () => {
    expect(getOverviewMetric(plugin({ data: null, loading: true }), { displayMode: "left", now: NOW })).toMatchObject({
      state: "loading",
      valueText: "…",
    })

    const auth = getOverviewMetric(
      plugin({ error: "Please sign in to Cursor" }),
      { displayMode: "left", now: NOW }
    )
    expect(auth).toMatchObject({
      state: "auth",
      valueText: "Sign in",
      statusLabel: "Sign-in required",
      windowLabel: "Open Codex to connect",
    })

    const apiKeyAuth = getOverviewMetric(
      plugin({ meta: { ...plugin().meta, id: "openrouter", name: "OpenRouter" }, error: "Missing API key" }),
      { displayMode: "left", now: NOW }
    )
    expect(apiKeyAuth.windowLabel).toBe("Open OpenRouter to add an API key")

    const stale = getOverviewMetric(plugin({ error: "Service unavailable" }), {
      displayMode: "left",
      now: NOW,
      timeFormatMode: "24h",
    })
    expect(stale.state).toBe("stale")
    expect(stale.valueText).toBe("Stale")
    expect(stale.statusLabel).toBe("Stale reading")
    expect(stale.windowLabel).toMatch(/^Last good reading at /)

    const failed = getOverviewMetric(
      plugin({ data: null, error: "Service unavailable", lastUpdatedAt: null }),
      { displayMode: "left", now: NOW }
    )
    expect(failed.state).toBe("error")
    expect(failed.valueText).toBe("No reading")

    const unavailable = getOverviewMetric(
      plugin({ data: null, loading: false, error: null }),
      { displayMode: "left", now: NOW }
    )
    expect(unavailable.state).toBe("unavailable")
    expect(unavailable.valueText).toBe("No reading")
  })

  it("returns a muted paused status for a switch-required saved login badge", () => {
    const switched = plugin({
      meta: {
        ...plugin().meta,
        id: "claude",
        name: "Claude",
        primaryCandidates: ["Session"],
        weeklyCandidate: "Weekly",
        lines: [
          { type: "progress", label: "Session", scope: "overview" },
          { type: "progress", label: "Weekly", scope: "overview" },
        ],
      },
      data: {
        providerId: "claude",
        displayName: "Claude",
        iconUrl: "",
        lines: [{ type: "badge", label: "Status", text: SWITCH_LOGIN_HINT }],
      },
    })

    expect(SWITCH_LOGIN_HINT).toBe("Switch to this login to refresh")
    expect(getSwitchLoginBadge(switched)?.label).toBe("Status")
    expect(getOverviewMetric(switched, { displayMode: "left", now: NOW })).toMatchObject({
      state: "switch",
      tone: "muted",
      statusLabel: "Needs switch",
      valueText: "Paused",
      windowLabel: "Switch to this login to refresh",
      trackFraction: null,
      kind: "status",
    })
    expect(needsAttention(getOverviewMetric(switched, { displayMode: "left", now: NOW }).state)).toBe(false)

    const similar = plugin({
      ...switched,
      data: {
        ...switched.data!,
        lines: [{ type: "badge", label: "Status", text: `${SWITCH_LOGIN_HINT} now` }],
      },
    })
    expect(getSwitchLoginBadge(similar)).toBeNull()
  })

  it("renders balance and text providers in rows", () => {
    const balance = plugin({
      meta: { ...plugin().meta, id: "openrouter", name: "OpenRouter", primaryCandidates: [], lines: [{ type: "text", label: "Account balance", scope: "overview" }] },
      data: {
        providerId: "openrouter",
        displayName: "OpenRouter",
        iconUrl: "",
        lines: [{ type: "text", label: "Account balance", value: "$18.42", amountUsd: 18.42 }],
      },
    })
    const metric = getOverviewMetric(balance, { displayMode: "left", now: NOW, currency: "USD" })
    expect(metric).toMatchObject({
      kind: "balance",
      valueText: "$18.42",
      windowLabel: "Account balance",
      trackFraction: null,
    })

    const text = plugin({
      meta: { ...plugin().meta, primaryCandidates: [], lines: [{ type: "text", label: "Note", scope: "overview" }] },
      data: {
        providerId: "x",
        displayName: "X",
        iconUrl: "",
        lines: [{ type: "text", label: "Note", value: "No limit" }],
      },
    })
    expect(getOverviewMetric(text, { displayMode: "left", now: NOW })).toMatchObject({
      kind: "text",
      valueText: "No limit",
      windowLabel: "Note",
    })

    const empty = plugin({
      meta: { ...plugin().meta, primaryCandidates: [], lines: [] },
      data: { providerId: "x", displayName: "X", iconUrl: "", lines: [{ type: "badge", label: "Plan", text: "Free" }] },
    })
    expect(getOverviewMetric(empty, { displayMode: "left", now: NOW }).windowLabel).toBe("Plan")
  })

  it("formats balance amounts with optional GBP conversion", () => {
    expect(formatBalanceAmount(18.42)).toBe("$18.42")
    expect(formatBalanceAmount(18.42, "USD", { rate: 0.8, date: "2026-12-19", fetchedAt: 0 })).toBe("$18.42")
    expect(formatBalanceAmount(10, "GBP", { rate: 0.8, date: "2026-12-19", fetchedAt: 0 })).toBe("≈ £8.00")
    expect(formatBalanceAmount(10, "GBP", null)).toBe("$10.00")
  })


  it("prefers manifest overview text and allowances over detail spending", () => {
    const meta = {
      ...plugin().meta,
      id: "openrouter",
      name: "OpenRouter",
      primaryCandidates: [],
      lines: [
        { type: "text" as const, label: "Account balance", scope: "overview" as const },
        { type: "text" as const, label: "Key remaining", scope: "overview" as const },
        { type: "text" as const, label: "Key limit", scope: "detail" as const },
        { type: "text" as const, label: "Key usage", scope: "detail" as const },
      ],
    }
    const make = (lines: MetricLine[]) =>
      plugin({
        meta,
        data: {
          providerId: "openrouter",
          displayName: "OpenRouter",
          iconUrl: "",
          lines,
        },
      })

    const unlimited = make([
      { type: "text", label: "Account balance", value: "Management key required" },
      { type: "text", label: "Key limit", value: "No key spending limit" },
      { type: "text", label: "Key usage", value: "$42.37", amountUsd: 42.37 },
    ])
    expect(getOverviewMetric(unlimited, { displayMode: "left", now: NOW })).toMatchObject({
      kind: "text",
      state: "normal",
      statusLabel: "Available",
      valueText: "Management key required",
      windowLabel: "Account balance",
    })
    expect(getOverviewMetric(unlimited, { displayMode: "left", now: NOW }).amountUsd).toBeUndefined()
    expect(getDetailLines(unlimited, ["Account balance"]).map((line) => line.label)).toEqual([
      "Key limit",
      "Key usage",
    ])

    const limited = make([
      { type: "text", label: "Account balance", value: "Management key required" },
      { type: "text", label: "Key remaining", value: "$5.00", amountUsd: 5 },
      { type: "text", label: "Key usage", value: "$42.37", amountUsd: 42.37 },
    ])
    expect(getOverviewMetric(limited, { displayMode: "left", now: NOW })).toMatchObject({
      kind: "balance",
      state: "normal",
      valueText: "$5.00",
      windowLabel: "Key remaining",
      amountUsd: 5,
    })

    const management = make([
      { type: "text", label: "Account balance", value: "$18.42", amountUsd: 18.42 },
      { type: "text", label: "Key remaining", value: "$5.00", amountUsd: 5 },
      { type: "text", label: "Key usage", value: "$42.37", amountUsd: 42.37 },
    ])
    expect(getOverviewMetric(management, { displayMode: "left", now: NOW })).toMatchObject({
      kind: "balance",
      state: "normal",
      valueText: "$18.42",
      windowLabel: "Account balance",
      amountUsd: 18.42,
    })

    expect(
      getOverviewMetric(
        plugin({
          meta: { ...plugin().meta, id: "cheaperinference", name: "CheaperInference" },
          error: "API key required",
        }),
        { displayMode: "left", now: NOW }
      ).windowLabel
    ).toBe("Open CheaperInference to add an API key")
  })

  it("preserves overage used values while clamping remaining, track, state and pace", () => {
    expect(formatAllowanceValue(575, 500, { kind: "count", suffix: "credits" }, "used")).toBe(
      "575 credits used"
    )
    expect(formatAllowanceValue(575, 500, { kind: "count", suffix: "credits" }, "left")).toBe(
      "0 credits left"
    )
    expect(formatAllowanceValue(120, 100, { kind: "percent" }, "used")).toBe("120% used")
    expect(formatAllowanceValue(120, 100, { kind: "percent" }, "left")).toBe("0% left")

    const kiroLine: Extract<MetricLine, { type: "progress" }> = {
      type: "progress",
      label: "Credits",
      used: 575,
      limit: 500,
      format: { kind: "count", suffix: "credits" },
      resetsAt: iso(3 * HOUR),
      periodDurationMs: 6 * HOUR,
    }
    const kiro = plugin({
      meta: {
        ...plugin().meta,
        id: "kiro",
        name: "Kiro",
        primaryCandidates: ["Credits"],
        lines: [{ type: "progress", label: "Credits", scope: "overview" }],
      },
      data: {
        providerId: "kiro",
        displayName: "Kiro",
        iconUrl: "",
        lines: [kiroLine],
      },
    })
    expect(getOverviewMetric(kiro, { displayMode: "used", now: NOW })).toMatchObject({
      state: "out",
      statusLabel: "Limit reached",
      valueText: "575 credits used",
      trackFraction: 1,
    })
    expect(getOverviewMetric(kiro, { displayMode: "left", now: NOW })).toMatchObject({
      state: "out",
      valueText: "0 credits left",
      trackFraction: 0,
    })
    const usedDetail = getWindowDetail(kiroLine, { displayMode: "used", now: NOW })
    expect(usedDetail).toMatchObject({
      state: "out",
      remainingPercent: 0,
      valueText: "575 credits used",
    })
    expect(usedDetail.usedPercent).toBeCloseTo(115)
    expect(usedDetail.pace).toMatchObject({
      ahead: true,
      label: "Above pace",
    })
    expect(usedDetail.pace?.usedPercent).toBeCloseTo(115)
    expect(usedDetail.pace?.elapsedPercent).toBeCloseTo(50)
    expect(getWindowDetail(kiroLine, { displayMode: "left", now: NOW }).valueText).toBe(
      "0 credits left"
    )

    const percentLine: Extract<MetricLine, { type: "progress" }> = {
      type: "progress",
      label: "Session",
      used: 120,
      limit: 100,
      format: { kind: "percent" },
      resetsAt: iso(3 * HOUR),
      periodDurationMs: 6 * HOUR,
    }
    const percent = plugin({
      data: { ...plugin().data!, lines: [percentLine] },
    })
    expect(getOverviewMetric(percent, { displayMode: "used", now: NOW })).toMatchObject({
      state: "out",
      valueText: "120% used",
      trackFraction: 1,
    })
    expect(getOverviewMetric(percent, { displayMode: "left", now: NOW })).toMatchObject({
      state: "out",
      valueText: "0% left",
      trackFraction: 0,
    })
    const percentDetail = getWindowDetail(percentLine, { displayMode: "used", now: NOW })
    expect(percentDetail).toMatchObject({
      state: "out",
      usedPercent: 120,
      remainingPercent: 0,
      valueText: "120% used",
    })
    expect(percentDetail.pace).toMatchObject({
      ahead: true,
      label: "Above pace",
      usedPercent: 120,
    })
  })

  it("renders badge text explicitly and no-data badges as unavailable", () => {
    const zai = plugin({
      meta: {
        ...plugin().meta,
        id: "zai",
        name: "Z.ai",
        primaryCandidates: ["Session"],
        lines: [
          { type: "progress", label: "Session", scope: "overview" },
          { type: "progress", label: "Weekly", scope: "overview" },
        ],
      },
      data: {
        providerId: "zai",
        displayName: "Z.ai",
        iconUrl: "",
        lines: [{ type: "badge", label: "Session", text: "No usage data" }],
      },
    })
    expect(getOverviewMetric(zai, { displayMode: "left", now: NOW })).toMatchObject({
      state: "unavailable",
      tone: "warn",
      statusLabel: "No reading",
      valueText: "No usage data",
      windowLabel: "Session",
      trackFraction: null,
      kind: "status",
    })

    const providers: Array<[string, string, string]> = [
      ["claude", "Claude", "Session"],
      ["factory", "Factory", "Standard"],
      ["kimi", "Kimi", "Session"],
      ["opencode-go", "OpenCode Go", "Session"],
      ["copilot", "Copilot", "Premium"],
    ]
    for (const [id, name, overviewLabel] of providers) {
      const noData = plugin({
        meta: {
          ...plugin().meta,
          id,
          name,
          primaryCandidates: [overviewLabel],
          lines: [{ type: "progress", label: overviewLabel, scope: "overview" }],
        },
        data: {
          providerId: id,
          displayName: name,
          iconUrl: "",
          lines: [{ type: "badge", label: "Status", text: "No usage data" }],
        },
      })
      const metric = getOverviewMetric(noData, { displayMode: "left", now: NOW })
      expect(metric).toMatchObject({
        state: "unavailable",
        statusLabel: "No reading",
        valueText: "No usage data",
        windowLabel: "Status",
        kind: "status",
      })
      expect(metric.statusLabel).not.toBe("Available")
      expect(metric.valueText).not.toBe("Status")
    }

    const tier = plugin({
      meta: {
        ...plugin().meta,
        id: "mock",
        name: "Mock",
        primaryCandidates: [],
        lines: [{ type: "badge", label: "Tier", scope: "overview" }],
      },
      data: {
        providerId: "mock",
        displayName: "Mock",
        iconUrl: "",
        lines: [{ type: "badge", label: "Tier", text: "Enterprise" }],
      },
    })
    expect(getOverviewMetric(tier, { displayMode: "left", now: NOW })).toMatchObject({
      state: "normal",
      statusLabel: "Available",
      valueText: "Enterprise",
      windowLabel: "Tier",
      kind: "text",
    })
  })

  it("does not promote unmatched detail progress when overview lines are declared", () => {
    const p = plugin({
      meta: {
        ...plugin().meta,
        id: "claude",
        name: "Claude",
        primaryCandidates: ["Session"],
        lines: [
          { type: "progress", label: "Session", scope: "overview" },
          { type: "progress", label: "Sonnet", scope: "detail" },
        ],
      },
      data: {
        providerId: "claude",
        displayName: "Claude",
        iconUrl: "",
        lines: [
          {
            type: "progress",
            label: "Sonnet",
            used: 25,
            limit: 100,
            format: { kind: "percent" },
          },
        ],
      },
    })
    expect(getPrimaryProgressLine(p)).toBeNull()
    expect(getOverviewTextLine(p)).toBeNull()
    expect(getOverviewMetric(p, { displayMode: "left", now: NOW })).toMatchObject({
      state: "unavailable",
      statusLabel: "No reading",
      valueText: "No reading",
      windowLabel: "No metrics reported",
    })
  })

  it("computes detail window values, pace and clock help", () => {
    const line = plugin().data!.lines[0] as Extract<MetricLine, { type: "progress" }>
    const detail = getWindowDetail(line, { displayMode: "left", now: NOW, timeFormatMode: "24h" })
    expect(detail.valueText).toBe("59% left")
    expect(detail.usedPercent).toBeCloseTo(41)
    expect(detail.resetText).toBe("Resets in 1h 34m")
    expect(detail.state).toBe("normal")
    expect(detail.pace).not.toBeNull()
    expect(detail.pace?.ahead).toBe(false)
    expect(detail.pace?.label).toBe("On pace")
    expect(detail.pace?.help).toMatch(/^Tick marks the share of the window elapsed\. Resets /)
    expect(formatClockTime(NOW, "24h")).toMatch(/\d{2}:\d{2}/)

    const aheadLine: Extract<MetricLine, { type: "progress" }> = {
      type: "progress",
      label: "Session",
      used: 80,
      limit: 100,
      format: { kind: "percent" },
      resetsAt: iso(2 * HOUR),
      periodDurationMs: 5 * HOUR,
    }
    const aheadDetail = getWindowDetail(aheadLine, { displayMode: "left", now: NOW })
    expect(aheadDetail.pace).toMatchObject({
      ahead: true,
      label: "Above pace",
      usedPercent: 80,
    })
    expect(aheadDetail.pace?.detail).toContain("points ahead of even use")

    const noPace = getWindowDetail(
      { type: "progress", label: "Session", used: 10, limit: 100, format: { kind: "percent" } },
      { displayMode: "left", now: NOW }
    )
    expect(noPace.pace).toBeNull()
    expect(noPace.resetText).toBeNull()
  })

  it("returns detail lines excluding the chosen labels and lists charts", () => {
    const p = plugin({
      data: {
        ...plugin().data!,
        lines: [
          ...plugin().data!.lines,
          { type: "text", label: "Credits", value: "12.4" },
          { type: "badge", label: "Pay as you go", text: "Off" },
          { type: "barChart", label: "Usage Trend", points: [{ label: "Mon", value: 1.2, valueLabel: "1.2M" }] },
        ],
      },
    })
    const details = getDetailLines(p, ["Session", "Weekly"])
    expect(details.map((line) => line.label)).toEqual(["Credits", "Pay as you go", "Usage Trend"])
    const charts = getBarChartLines(p)
    expect(charts).toHaveLength(1)
    expect(describeChartPoints("Usage Trend", charts[0].points)).toBe("Usage Trend. Mon: 1.2M")
  })

  it("describes provider subtitle states", () => {
    expect(pluginSubtitle(plugin())).toBe("Plus")
    expect(pluginSubtitle(plugin({ error: "Network down" }))).toBe("Cached usage")
    expect(pluginSubtitle(plugin({ error: "Please sign in" }))).toBe("Sign-in required")
    expect(pluginSubtitle(plugin({ data: null, error: "Network down" }))).toBe("Update failed")
    expect(pluginSubtitle(plugin({ data: null, loading: false, error: null }))).toBe("")
  })
})
