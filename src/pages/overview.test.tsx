import { fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const gbpState = vi.hoisted(() => ({
  quote: null as { rate: number; date: string; fetchedAt: number } | null,
  enabled: false,
}))

vi.mock("@/lib/gbp-rate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gbp-rate")>()
  return {
    ...actual,
    useGbpRate: (enabled: boolean) => {
      gbpState.enabled = enabled
      return { quote: gbpState.quote, loading: false, failed: false }
    },
  }
})

const onboardingMock = vi.hoisted(() => vi.fn())

vi.mock("@/components/onboarding", () => ({
  Onboarding: (props: unknown) => {
    onboardingMock(props)
    return <div data-testid="onboarding" />
  },
}))

import { OverviewPage, type OverviewPageProps } from "@/pages/overview"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import type { MetricLine, PluginMeta } from "@/lib/plugin-types"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"
import { useAppUiStore } from "@/stores/app-ui-store"

const NOW = new Date("2026-12-19T12:00:00.000Z").getTime()

function createPlugin({
  id,
  name = id,
  lines = [],
  dataLines,
  loading = false,
  error = null,
  primaryCandidates = [],
  weeklyCandidate,
  lastUpdatedAt = null,
}: {
  id: string
  name?: string
  lines?: PluginMeta["lines"]
  dataLines?: MetricLine[]
  loading?: boolean
  error?: string | null
  primaryCandidates?: string[]
  weeklyCandidate?: string
  lastUpdatedAt?: number | null
}): DisplayPluginState {
  return {
    meta: {
      id,
      name,
      iconUrl: `${id}.svg`,
      brandColor: "#123456",
      lines,
      primaryCandidates,
      weeklyCandidate,
    },
    data: dataLines
      ? {
          providerId: id,
          displayName: name,
          iconUrl: `${id}.svg`,
          lines: dataLines,
        }
      : null,
    loading,
    error,
    lastManualRefreshAt: null,
    lastUpdatedAt,
  }
}

function progressLine(
  label: string,
  used: number,
  limit: number,
  resetsAt?: string
): MetricLine {
  return {
    type: "progress",
    label,
    used,
    limit,
    format: { kind: "percent" },
    resetsAt,
  }
}

function createProps(overrides: Partial<OverviewPageProps> = {}): OverviewPageProps {
  return {
    plugins: [],
    allPlugins: [],
    onSetEnabled: vi.fn(),
    onRetryPlugin: vi.fn(),
    onSelectProvider: vi.fn(),
    onOpenSettings: vi.fn(),
    displayMode: "left",
    resetTimerDisplayMode: "relative",
    timeFormatMode: "auto",
    ...overrides,
  }
}

const future = (ms: number) => new Date(NOW + ms).toISOString()

describe("OverviewPage", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    onboardingMock.mockReset()
    gbpState.quote = null
    gbpState.enabled = false
    useAppPreferencesStore.getState().resetState()
    useAppUiStore.getState().resetState()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("renders onboarding when no providers are enabled", () => {
    const props = createProps({
      allPlugins: [{ id: "a", name: "Alpha", enabled: false, iconUrl: "a.svg" }],
    })
    render(<OverviewPage {...props} />)

    expect(screen.getByTestId("onboarding")).toBeInTheDocument()
    expect(onboardingMock).toHaveBeenCalledWith({
      plugins: props.allPlugins,
      onSetEnabled: props.onSetEnabled,
    })
  })

  it("renders allowance columns for remaining and used modes", () => {
    const plugin = createPlugin({
      id: "alpha",
      dataLines: [progressLine("Session", 40, 100, future(2 * 3600_000))],
      primaryCandidates: ["Session"],
    })

    const { rerender } = render(
      <OverviewPage {...createProps({ plugins: [plugin], displayMode: "left" })} />
    )
    expect(screen.getByText("Provider")).toBeInTheDocument()
    expect(screen.getByText("Remaining allowance")).toBeInTheDocument()

    rerender(
      <OverviewPage {...createProps({ plugins: [plugin], displayMode: "used" })} />
    )
    expect(screen.getByText("Used allowance")).toBeInTheDocument()
  })

  it("renders normal, near, out, and soon row states with accessible labels", () => {
    const plugins = [
      createPlugin({
        id: "normal",
        name: "Normal",
        dataLines: [progressLine("Session", 40, 100, future(2 * 3600_000))],
        primaryCandidates: ["Session"],
      }),
      createPlugin({
        id: "near",
        name: "Near",
        dataLines: [progressLine("Session", 92, 100, future(2 * 3600_000))],
        primaryCandidates: ["Session"],
      }),
      createPlugin({
        id: "out",
        name: "Out",
        dataLines: [progressLine("Session", 100, 100, future(2 * 3600_000))],
        primaryCandidates: ["Session"],
      }),
      createPlugin({
        id: "soon",
        name: "Soon",
        dataLines: [progressLine("Session", 50, 100, future(10 * 60_000))],
        primaryCandidates: ["Session"],
      }),
    ]

    render(<OverviewPage {...createProps({ plugins })} />)

    const normal = screen.getByRole("button", { name: /^Normal, Available, 60% left/ })
    expect(normal).toHaveClass("qq-tone-normal")
    expect(normal.className).toContain("min-h-[53px]")
    expect(normal.querySelector(".qq-track")).not.toBeNull()
    expect(normal).toHaveAttribute("title", expect.stringContaining("Resets"))

    const near = screen.getByRole("button", { name: /^Near, Near limit, 8% left/ })
    expect(near).toHaveClass("qq-tone-near")
    expect(screen.getAllByText("Near limit").length).toBeGreaterThan(0)
    expect(screen.getByRole("button", { name: /^Near, Near limit, 8% left, Session · Resets in 2h 0m/ })).toBe(near)

    const out = screen.getByRole("button", { name: /^Out, Limit reached, 0% left/ })
    expect(out).toHaveClass("qq-tone-out")

    const soon = screen.getByRole("button", { name: /^Soon, Resets soon, 50% left/ })
    expect(soon).toHaveClass("qq-tone-soon")
  })

  it("renders a switch-required saved login as a muted paused account row", () => {
    const base = createPlugin({
      id: "claude",
      name: "Claude",
      lines: [
        { type: "progress", label: "Session", scope: "overview" },
        { type: "progress", label: "Weekly", scope: "overview" },
      ],
      primaryCandidates: ["Session"],
      weeklyCandidate: "Weekly",
      dataLines: [
        { type: "badge", label: "Status", text: "Switch to this login to refresh" },
      ],
    })
    const plugin: DisplayPluginState = {
      ...base,
      accountKey: "claude:work",
      account: {
        id: "claude:work",
        providerId: "claude",
        kind: "folder",
        displayLabel: "Work",
        enabled: true,
      },
      data: {
        ...base.data!,
        accountId: "claude:work",
        accountLabel: "Work",
      },
    }

    render(<OverviewPage {...createProps({ plugins: [plugin] })} />)

    const row = screen.getByRole("button", {
      name: "Claude, Work, Needs switch, Paused, Switch to this login to refresh",
    })
    expect(row).toHaveClass("qq-tone-muted")
    expect(row).not.toHaveClass("qq-tone-warn")
    expect(within(row).getByText("Needs switch")).toBeInTheDocument()
    expect(within(row).getByText("Paused")).toBeInTheDocument()
    expect(within(row).getByText("Switch to this login to refresh")).toBeInTheDocument()
    expect(screen.queryByText(/Sign-in required|Update failed/)).toBeNull()
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull()
  })

  it("orders rows manually, by attention, and keeps manual order for weekly", () => {
    const plugins = [
      createPlugin({
        id: "normal",
        name: "Normal",
        dataLines: [progressLine("Session", 40, 100, future(2 * 3600_000))],
        primaryCandidates: ["Session"],
      }),
      createPlugin({
        id: "out",
        name: "Out",
        dataLines: [progressLine("Session", 100, 100, future(2 * 3600_000))],
        primaryCandidates: ["Session"],
      }),
      createPlugin({
        id: "near",
        name: "Near",
        dataLines: [progressLine("Session", 92, 100, future(2 * 3600_000))],
        primaryCandidates: ["Session"],
      }),
    ]

    const { rerender } = render(
      <OverviewPage {...createProps({ plugins })} />
    )
    let rows = screen.getAllByRole("button")
    expect(rows.map((row) => row.getAttribute("aria-label")?.split(",")[0])).toEqual([
      "Normal",
      "Out",
      "Near",
    ])

    useAppUiStore.getState().setOverviewSort("attention")
    rerender(<OverviewPage {...createProps({ plugins })} />)
    rows = screen.getAllByRole("button")
    expect(rows.map((row) => row.getAttribute("aria-label")?.split(",")[0])).toEqual([
      "Out",
      "Near",
      "Normal",
    ])

    const weeklyPlugin = createPlugin({
      id: "weekly",
      name: "Weekly",
      dataLines: [
        progressLine("Session", 10, 100, future(2 * 3600_000)),
        progressLine("Weekly", 80, 100, future(48 * 3600_000)),
      ],
      primaryCandidates: ["Session"],
      weeklyCandidate: "Weekly",
    })
    useAppUiStore.getState().setOverviewSort("weekly")
    rerender(<OverviewPage {...createProps({ plugins: [weeklyPlugin] })} />)
    const weeklyRow = screen.getByRole("button", { name: /^Weekly, Available, 20% left, Weekly · / })
    expect(weeklyRow).toBeInTheDocument()

    useAppUiStore.getState().setOverviewSort("manual")
    rerender(<OverviewPage {...createProps({ plugins: [weeklyPlugin] })} />)
    expect(screen.getByRole("button", { name: /^Weekly, Available, 90% left, Session · / })).toBeInTheDocument()
  })

  it("hides row tracks and shortens rows in compact density", () => {
    const plugin = createPlugin({
      id: "alpha",
      dataLines: [progressLine("Session", 40, 100, future(2 * 3600_000))],
      primaryCandidates: ["Session"],
    })

    useAppPreferencesStore.getState().setRowDensity("compact")
    const { container } = render(
      <OverviewPage {...createProps({ plugins: [plugin] })} />
    )

    expect(container.querySelector(".qq-compact")).not.toBeNull()
    expect(container.querySelector(".qq-track")).toBeNull()
    expect(screen.getByRole("button")).toHaveClass("min-h-[42px]")
  })

  it("navigates to a provider when a row is activated", () => {
    const onSelectProvider = vi.fn()
    const plugin = createPlugin({
      id: "alpha",
      name: "Alpha",
      dataLines: [progressLine("Session", 40, 100, future(2 * 3600_000))],
      primaryCandidates: ["Session"],
    })

    render(
      <OverviewPage {...createProps({ plugins: [plugin], onSelectProvider })} />
    )

    fireEvent.click(screen.getByRole("button", { name: /^Alpha/ }))
    expect(onSelectProvider).toHaveBeenCalledWith("alpha")
  })

  it("renders loading rows with an accessible status and no fake values", () => {
    const plugin = createPlugin({ id: "alpha", name: "Alpha", loading: true })
    render(<OverviewPage {...createProps({ plugins: [plugin] })} />)

    const row = screen.getByRole("button", { name: "Alpha, Loading usage" })
    expect(row).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent("Loading usage")
    expect(row).not.toHaveTextContent("…")
  })

  it("formats balance rows with the selected currency", () => {
    const plugin = createPlugin({
      id: "openrouter",
      name: "OpenRouter",
      dataLines: [{ type: "text", label: "Account balance", value: "$18.42", amountUsd: 18.42 }],
    })

    useAppPreferencesStore.getState().setBalanceCurrency("GBP")
    gbpState.quote = { rate: 0.8, date: "2026-12-19", fetchedAt: NOW }

    render(<OverviewPage {...createProps({ plugins: [plugin] })} />)

    expect(gbpState.enabled).toBe(true)
    const row = screen.getByRole("button", {
      name: "OpenRouter, Available, ≈ £14.74, Account balance",
    })
    expect(row).toBeInTheDocument()
    expect(row.querySelector(".qq-track")).toBeNull()

    gbpState.quote = null
    useAppPreferencesStore.getState().setBalanceCurrency("USD")
  })
})

describe("OverviewPage multi-account rows", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    useAppPreferencesStore.getState().resetState()
    useAppUiStore.getState().resetState()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function claudeRows() {
    const defaultData = {
      providerId: "claude",
      displayName: "Claude",
      iconUrl: "claude.svg",
      lines: [progressLine("Session", 40, 100, future(2 * 3600_000))],
    }
    const workData = {
      providerId: "claude",
      displayName: "Claude",
      iconUrl: "claude.svg",
      lines: [progressLine("Session", 80, 100, future(2 * 3600_000))],
      accountId: "claude:abcd1234",
      accountLabel: "Work",
    }
    const base = createPlugin({
      id: "claude",
      name: "Claude",
      primaryCandidates: ["Session"],
    })
    const defaultRow: DisplayPluginState = {
      ...base,
      accountKey: "claude",
      account: {
        id: "claude",
        providerId: "claude",
        kind: "default",
        displayLabel: "Current login",
        enabled: true,
      },
      data: defaultData,
    }
    const workRow: DisplayPluginState = {
      ...base,
      accountKey: "claude:abcd1234",
      account: {
        id: "claude:abcd1234",
        providerId: "claude",
        kind: "folder",
        displayLabel: "Work",
        configDir: "C:\\Users\\me\\.claude-work",
        enabled: true,
      },
      data: workData,
    }
    return [defaultRow, workRow]
  }

  function fixtureRow(used = 95): DisplayPluginState {
    const base = createPlugin({
      id: "claude",
      name: "Claude",
      primaryCandidates: ["Session"],
    })
    return {
      ...base,
      accountKey: "claude:fixture",
      account: {
        id: "claude:fixture",
        providerId: "claude",
        kind: "fixture",
        displayLabel: "Test account 2",
        enabled: true,
        fixture: "claude-test-2",
      },
      data: {
        providerId: "claude",
        displayName: "Claude",
        iconUrl: "claude.svg",
        lines: [progressLine("Session", used, 100, future(2 * 3600_000))],
        accountId: "claude:fixture",
        accountLabel: "Test account 2",
      },
    }
  }

  it("groups two accounts under a provider heading and selects account rows", () => {
    const onSelectProvider = vi.fn()
    const rows = claudeRows()
    render(
      <OverviewPage
        {...createProps({ plugins: rows, onSelectProvider })}
      />
    )

    expect(screen.getByText("2 accounts")).toBeInTheDocument()
    const defaultButton = screen.getByRole("button", {
      name: /^Claude, Current login, Available, 60% left/,
    })
    const workButton = screen.getByRole("button", {
      name: /^Claude, Work, Available, 20% left/,
    })
    expect(defaultButton).toHaveAttribute("data-quota-provider", "claude")
    expect(workButton).toHaveAttribute("data-quota-provider", "claude:abcd1234")
    expect(defaultButton).toHaveTextContent("Current login")
    expect(workButton).toHaveTextContent("Work")
    expect(screen.getByText("60% left")).toBeInTheDocument()
    expect(screen.getByText("20% left")).toBeInTheDocument()

    fireEvent.click(workButton)
    expect(onSelectProvider).toHaveBeenCalledWith("claude:abcd1234")
  })

  it("keeps a single default account row unchanged even with account metadata", () => {
    const rows = claudeRows()
    render(
      <OverviewPage {...createProps({ plugins: [rows[0]!] })} />
    )

    expect(screen.queryByText("2 accounts")).toBeNull()
    expect(screen.queryByText("Current login")).toBeNull()
    const row = screen.getByRole("button", { name: /^Claude, Available, 60% left/ })
    expect(row).toHaveTextContent("Claude")
  })

  it("keeps fixture rows visible with a Test tag but excludes them from the account count", () => {
    const [defaultRow] = claudeRows()
    const fixture = fixtureRow()
    render(
      <OverviewPage
        {...createProps({ plugins: [defaultRow!, fixture] })}
      />
    )

    expect(screen.getByText("1 account")).toBeInTheDocument()
    expect(screen.queryByText("2 accounts")).toBeNull()
    const fixtureButton = screen.getByRole("button", {
      name: /^Claude, Test account 2, Test, Near limit, 5% left/,
    })
    expect(within(fixtureButton).getByText("Test")).toBeInTheDocument()
    expect(fixtureButton).toHaveTextContent("Test account 2")
  })

  it("sorts fixture rows last in attention order", () => {
    useAppUiStore.getState().setOverviewSort("attention")
    const [defaultRow, workRow] = claudeRows()
    const fixture = fixtureRow(95)
    const { container } = render(
      <OverviewPage
        {...createProps({
          plugins: [defaultRow!, fixture, workRow!],
        })}
      />
    )

    const orderedKeys = Array.from(
      container.querySelectorAll("[data-quota-provider]")
    ).map((element) => element.getAttribute("data-quota-provider"))
    expect(orderedKeys).toEqual(["claude", "claude:abcd1234", "claude:fixture"])
  })
})
