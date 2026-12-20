import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock, openUrlMock, gbpState } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  openUrlMock: vi.fn(),
  gbpState: {
    quote: null as { rate: number; date: string; fetchedAt: number } | null,
    loading: false,
    failed: false,
    enabled: false,
  },
}))

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: openUrlMock }))

vi.mock("@/lib/gbp-rate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gbp-rate")>()
  return {
    ...actual,
    useGbpRate: (enabled: boolean) => {
      gbpState.enabled = enabled
      return { quote: gbpState.quote, loading: gbpState.loading, failed: gbpState.failed }
    },
  }
})

vi.mock("@/lib/platform", () => ({ isMac: true, isWindows: false }))

import { GBP_RATE_URL, useGbpRateStore } from "@/lib/gbp-rate"
import { ProviderDetailPage, type ProviderDetailPageProps } from "@/pages/provider-detail"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import type { MetricLine, ProviderAccountKind } from "@/lib/plugin-types"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"

const NOW = Date.now()

function createPlugin({
  id = "codex",
  name = "Codex",
  lines = [],
  dataLines,
  primaryCandidates = [],
  weeklyCandidate,
  loading = false,
  error = null,
  links,
  lastUpdatedAt = null,
  lastManualRefreshAt = null,
}: {
  id?: string
  name?: string
  lines?: DisplayPluginState["meta"]["lines"]
  dataLines?: MetricLine[]
  primaryCandidates?: string[]
  weeklyCandidate?: string
  loading?: boolean
  error?: string | null
  links?: DisplayPluginState["meta"]["links"]
  lastUpdatedAt?: number | null
  lastManualRefreshAt?: number | null
}): DisplayPluginState {
  return {
    meta: {
      id,
      name,
      iconUrl: `${id}.svg`,
      brandColor: "#123456",
      lines,
      links,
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
    lastManualRefreshAt,
    lastUpdatedAt,
  }
}

function createProps(overrides: Partial<ProviderDetailPageProps> = {}): ProviderDetailPageProps {
  return {
    plugin: null,
    onRetry: vi.fn(),
    displayMode: "left",
    resetTimerDisplayMode: "relative",
    timeFormatMode: "auto",
    onResetTimerDisplayModeToggle: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  }
}

const isoFromNow = (ms: number) => new Date(Date.now() + ms).toISOString()

describe("ProviderDetailPage", () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(false)
    openUrlMock.mockReset()
    openUrlMock.mockResolvedValue(undefined)
    gbpState.quote = null
    gbpState.loading = false
    gbpState.failed = false
    gbpState.enabled = false
    useGbpRateStore.setState({ quote: null, loading: false, failed: false })
    useAppPreferencesStore.getState().resetState()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("shows not found when plugin missing", () => {
    render(<ProviderDetailPage {...createProps()} />)
    expect(screen.getByText("Provider not found")).toBeInTheDocument()
  })

  it("renders primary and weekly windows with pace, reset, chart, more lines, and links", async () => {
    // The local token chart marks the last point as today when its label
    // matches the current local date. Pin the clock so the 12/19 point stays
    // "today" regardless of when the suite runs.
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date(2026, 11, 19, 12, 0, 0))
    const user = userEvent.setup()
    const points = [
      { label: "12/17", value: 1_000, valueLabel: "1K tokens" },
      { label: "12/18", value: 2_000, valueLabel: "2K tokens" },
      { label: "12/19", value: 4_000, valueLabel: "4K tokens" },
    ]
    const plugin = createPlugin({
      dataLines: [
        {
          type: "progress",
          label: "Session",
          used: 40,
          limit: 100,
          format: { kind: "percent" },
          resetsAt: isoFromNow(3600_000),
          periodDurationMs: 2 * 3600_000,
        },
        {
          type: "progress",
          label: "Weekly",
          used: 62,
          limit: 100,
          format: { kind: "percent" },
          resetsAt: isoFromNow(48 * 3600_000),
        },
        { type: "progress", label: "Sonnet", used: 25, limit: 100, format: { kind: "percent" }, resetsAt: isoFromNow(24 * 3600_000) },
        { type: "text", label: "Credits", value: "$12.40" },
        { type: "badge", label: "Auto recharge", text: "Off" },
        { type: "barChart", label: "Usage Trend", points },
      ],
      primaryCandidates: ["Session"],
      weeklyCandidate: "Weekly",
      links: [
        { label: "Status", url: "https://status.example.com" },
        { label: "Bad link", url: "javascript:alert(1)" },
      ],
    })

    const props = createProps({ plugin })
    render(<ProviderDetailPage {...props} />)

    expect(screen.getByRole("heading", { name: "Session window" })).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Weekly window" })).toBeInTheDocument()
    expect(screen.getByText("60% left")).toBeInTheDocument()
    expect(screen.getByText("38% left")).toBeInTheDocument()
    expect(screen.getByText("40% used · 50% of time elapsed")).toBeInTheDocument()
    expect(screen.getByText("On pace")).toBeInTheDocument()
    expect(screen.getByText(/10 points under even use/)).toBeInTheDocument()
    expect(screen.getByText(/Tick marks the share of the window elapsed/)).toBeInTheDocument()

    const sessionBar = screen.getByRole("progressbar", { name: "Codex Session window" })
    expect(sessionBar).toHaveAttribute("aria-valuetext", "40% used")
    expect(sessionBar).toHaveAttribute("aria-valuenow", "40")

    const resetButtons = screen.getAllByRole("button", { name: /Resets in / })
    expect(resetButtons.length).toBeGreaterThan(0)
    await user.click(resetButtons[0]!)
    expect(props.onResetTimerDisplayModeToggle).toHaveBeenCalledTimes(1)

    // Local token history
    expect(screen.getByText("Local token history")).toBeInTheDocument()
    expect(screen.getByText("3 days · Today is partial")).toBeInTheDocument()
    const chart = screen.getByRole("img", { name: /^Local token usage\. 12\/17: 1K tokens/ })
    expect(chart).toBeInTheDocument()
    expect(screen.getByTitle("12/19 · 4K tokens")).toBeInTheDocument()
    expect(screen.getByText("Daily token totals")).toBeInTheDocument()
    expect(screen.getAllByText("12/18").length).toBeGreaterThan(0)

    // More from provider includes remaining detail lines, excludes windows/chart
    expect(screen.getByText("More from Codex")).toBeInTheDocument()
    expect(screen.getByText("Credits")).toBeInTheDocument()
    expect(screen.getByText("$12.40")).toBeInTheDocument()
    expect(screen.getByText("Auto recharge")).toBeInTheDocument()
    expect(screen.getByText("Off")).toBeInTheDocument()
    expect(screen.getByText("Sonnet")).toBeInTheDocument()
    expect(screen.getByText(/75% left · Resets in/)).toBeInTheDocument()
    expect(screen.queryByText("Usage Trend")).not.toBeInTheDocument()

    // Links filtered to http(s)
    const statusLink = screen.getByRole("button", { name: "Status" })
    await user.click(statusLink)
    expect(openUrlMock).toHaveBeenCalledWith("https://status.example.com")
    expect(screen.queryByRole("button", { name: /Bad link/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "All providers" }))
    expect(props.onBack).toHaveBeenCalledTimes(1)
  })

  it("only renders one window when primary and weekly lines are the same", () => {
    const plugin = createPlugin({
      dataLines: [
        {
          type: "progress",
          label: "Weekly",
          used: 30,
          limit: 100,
          format: { kind: "percent" },
          resetsAt: isoFromNow(24 * 3600_000),
        },
      ],
      primaryCandidates: ["Weekly"],
      weeklyCandidate: "Weekly",
    })

    render(<ProviderDetailPage {...createProps({ plugin })} />)
    expect(screen.getAllByRole("heading", { name: "Weekly window" })).toHaveLength(1)
    expect(screen.getByText("70% left")).toBeInTheDocument()
  })

  it("renders balance detail for text providers and falls back to USD without a GBP quote", () => {
    const plugin = createPlugin({
      id: "openrouter",
      name: "OpenRouter",
      dataLines: [
        { type: "text", label: "Account balance", value: "$18.42", amountUsd: 18.42 },
        { type: "text", label: "This month", value: "$11.58", amountUsd: 11.58 },
      ],
      lastUpdatedAt: NOW,
    })

    useAppPreferencesStore.getState().setBalanceCurrency("GBP")

    const { rerender } = render(<ProviderDetailPage {...createProps({ plugin })} />)
    expect(gbpState.enabled).toBe(true)
    expect(screen.getByText("$18.42")).toBeInTheDocument()
    const fallbackStatuses = screen.getAllByText("GBP conversion unavailable; showing USD.")
    expect(fallbackStatuses.length).toBeGreaterThan(0)
    expect(fallbackStatuses[0]).toHaveAttribute("role", "status")
    expect(screen.queryByRole("button", { name: "Retry GBP rate" })).toBeNull()

    gbpState.quote = { rate: 0.8, date: "2026-12-19", fetchedAt: NOW }
    rerender(<ProviderDetailPage {...createProps({ plugin })} />)
    expect(screen.getByText("≈ £14.74")).toBeInTheDocument()
    expect(screen.queryByText("GBP conversion unavailable; showing USD.")).not.toBeInTheDocument()
    expect(screen.getByText("≈ £9.26")).toBeInTheDocument()
    expect(screen.getByText("$18.42 USD · ECB rate 2026-12-19")).toBeInTheDocument()
    expect(screen.getByText("$11.58 USD · ECB rate 2026-12-19")).toBeInTheDocument()
  })

  it("shows loading GBP rate status without retry while the rate loads", () => {
    const plugin = createPlugin({
      id: "openrouter",
      name: "OpenRouter",
      dataLines: [
        { type: "text", label: "Account balance", value: "$18.42", amountUsd: 18.42 },
        { type: "text", label: "This month", value: "$11.58", amountUsd: 11.58 },
      ],
      lastUpdatedAt: NOW,
    })
    useAppPreferencesStore.getState().setBalanceCurrency("GBP")
    gbpState.loading = true

    render(<ProviderDetailPage {...createProps({ plugin })} />)

    const statuses = screen.getAllByText("Loading GBP rate; showing USD.")
    expect(statuses.length).toBeGreaterThan(0)
    expect(statuses[0]).toHaveAttribute("role", "status")
    expect(screen.queryByRole("button", { name: "Retry GBP rate" })).toBeNull()
  })

  it("shows cached GBP rate provenance and retry when the rate fetch failed", async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"))
    vi.stubGlobal("fetch", fetchMock)
    const plugin = createPlugin({
      id: "openrouter",
      name: "OpenRouter",
      dataLines: [
        { type: "text", label: "Account balance", value: "$18.42", amountUsd: 18.42 },
        { type: "text", label: "This month", value: "$11.58", amountUsd: 11.58 },
      ],
      lastUpdatedAt: NOW,
    })
    useAppPreferencesStore.getState().setBalanceCurrency("GBP")
    gbpState.quote = { rate: 0.8, date: "2026-12-19", fetchedAt: NOW }
    gbpState.failed = true

    render(<ProviderDetailPage {...createProps({ plugin })} />)

    expect(screen.getByText("≈ £14.74")).toBeInTheDocument()
    expect(screen.getByText("$18.42 USD · ECB rate 2026-12-19 (cached)")).toBeInTheDocument()
    const more = screen.getByText("More from OpenRouter").closest("details")!
    expect(within(more).getByText("≈ £9.26")).toBeInTheDocument()
    expect(within(more).getByText("$11.58 USD · ECB rate 2026-12-19 (cached)")).toBeInTheDocument()
    const retryButtons = screen.getAllByRole("button", { name: "Retry GBP rate" })
    expect(retryButtons).toHaveLength(2)
    expect(within(more).getByRole("button", { name: "Retry GBP rate" })).toBeInTheDocument()

    await user.click(retryButtons[0]!)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(fetchMock).toHaveBeenCalledWith(
      GBP_RATE_URL,
      expect.objectContaining({ credentials: "omit" })
    )
    await waitFor(() => expect(useGbpRateStore.getState().loading).toBe(false))
    expect(useGbpRateStore.getState().failed).toBe(true)
  })

  it("falls back to USD with retry when no GBP quote exists and the fetch failed", () => {
    const plugin = createPlugin({
      id: "openrouter",
      name: "OpenRouter",
      dataLines: [
        { type: "text", label: "Account balance", value: "$18.42", amountUsd: 18.42 },
        { type: "text", label: "This month", value: "$11.58", amountUsd: 11.58 },
      ],
      lastUpdatedAt: NOW,
    })
    useAppPreferencesStore.getState().setBalanceCurrency("GBP")
    gbpState.failed = true

    render(<ProviderDetailPage {...createProps({ plugin })} />)

    expect(screen.getByText("$18.42")).toBeInTheDocument()
    expect(screen.getByText("$11.58")).toBeInTheDocument()
    const statuses = screen.getAllByText("GBP conversion unavailable; showing USD.")
    expect(statuses).toHaveLength(2)
    expect(statuses[0]).toHaveAttribute("role", "status")
    expect(screen.getAllByRole("button", { name: "Retry GBP rate" })).toHaveLength(2)
  })

  it.each(["openrouter", "cheaperinference"])("renders API key settings for %s", async (id) => {
    const plugin = createPlugin({ id, name: id })
    render(<ProviderDetailPage {...createProps({ plugin })} />)

    expect(screen.getByText("API keys are saved in the macOS Keychain.")).toBeInTheDocument()
    expect(screen.getByLabelText("API key")).toBeInTheDocument()
    expect(await screen.findByRole("button", { name: "Save key" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "All providers" })).toBeInTheDocument()
  })

  it("opens the API key disclosure and focuses the key input from the error recovery action", async () => {
    const user = userEvent.setup()
    const plugin = createPlugin({ id: "openrouter", name: "OpenRouter", error: "API key missing" })
    render(<ProviderDetailPage {...createProps({ plugin })} />)

    const disclosure = screen.getByText("API key", { selector: "summary" }).closest("details")!
    expect(disclosure.open).toBe(false)
    expect(screen.queryByText(/Settings/)).toBeNull()

    await user.click(screen.getByRole("button", { name: "Add API key" }))
    expect(disclosure.open).toBe(true)
    const input = await screen.findByLabelText("API key")
    await waitFor(() => expect(input).toHaveFocus())
  })

  it("scopes API-key editor state and focus requests to the active provider", async () => {
    const user = userEvent.setup()
    const openrouter = createPlugin({ id: "openrouter", name: "OpenRouter", error: "API key missing" })
    const cheaperinference = createPlugin({
      id: "cheaperinference",
      name: "CheaperInference",
      error: "API key missing",
    })
    const { rerender } = render(<ProviderDetailPage {...createProps({ plugin: openrouter })} />)

    await user.click(screen.getByRole("button", { name: "Add API key" }))
    const openRouterDetails = screen
      .getByText("API key", { selector: "summary" })
      .closest("details")!
    expect(openRouterDetails.open).toBe(true)
    const openRouterInput = screen.getByLabelText("API key")
    await waitFor(() => expect(openRouterInput).toHaveFocus())

    rerender(<ProviderDetailPage {...createProps({ plugin: cheaperinference })} />)
    expect(screen.getByRole("heading", { name: "Connect CheaperInference" })).toBeInTheDocument()
    const cheaperDetails = screen
      .getByText("API key", { selector: "summary" })
      .closest("details")!
    const cheaperInput = screen.getByLabelText("API key")
    await waitFor(() => expect(cheaperInput).toBeEnabled())
    expect(cheaperDetails.open).toBe(false)
    expect(cheaperInput).not.toHaveFocus()
  })

  it("does not steal focus when the API key disclosure is opened manually", async () => {
    const user = userEvent.setup()
    const plugin = createPlugin({ id: "openrouter", name: "OpenRouter" })
    render(<ProviderDetailPage {...createProps({ plugin })} />)

    await user.click(screen.getByText("API key", { selector: "summary" }))
    const input = screen.getByLabelText("API key")
    await waitFor(() => expect(input).toBeEnabled())
    expect(input).not.toHaveFocus()
  })

  it("passes refresh cooldown from lastManualRefreshAt and re-enables retry after it expires", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"))
    const onRetry = vi.fn()
    const plugin = createPlugin({
      id: "codex",
      name: "Codex",
      error: "Not logged in",
      lastManualRefreshAt: Date.now(),
    })
    render(<ProviderDetailPage {...createProps({ plugin, onRetry })} />)

    const check = screen.getByRole("button", { name: "Check connection" })
    expect(check).toBeDisabled()
    expect(screen.getByText("Available in 5m 0s")).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.getByText("Available in 4m 59s")).toBeInTheDocument()
    expect(check).toBeDisabled()

    act(() => {
      vi.advanceTimersByTime(299_000)
    })
    expect(screen.queryByText(/Available in/)).toBeNull()
    expect(check).toBeEnabled()

    fireEvent.click(check)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it("shows loading and no-reading states when no lines exist yet", () => {
    const loadingPlugin = createPlugin({ loading: true })
    const { rerender } = render(<ProviderDetailPage {...createProps({ plugin: loadingPlugin })} />)
    expect(screen.getByRole("status")).toHaveTextContent("Loading usage…")

    const emptyPlugin = createPlugin({})
    rerender(<ProviderDetailPage {...createProps({ plugin: emptyPlugin })} />)
    expect(screen.getByText(/No reading yet\./)).toBeInTheDocument()
  })

  it("shows the switch hint in a muted status section without an error note or Retry", () => {
    const plugin = createPlugin({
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
      lastUpdatedAt: NOW,
    })

    render(<ProviderDetailPage {...createProps({ plugin })} />)

    const hint = screen.getByText("Switch to this login to refresh")
    const section = hint.closest("section")
    expect(section).not.toBeNull()
    expect(section).toHaveAttribute("aria-label", "Status")
    expect(section).toHaveClass("qq-tone-muted")
    expect(section).not.toHaveClass("qq-tone-warn")
    expect(screen.getByRole("heading", { name: "Status" })).toBeInTheDocument()
    expect(screen.queryByText(/Sign-in required|Last known reading|Couldn't update/)).toBeNull()
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Check connection" })).toBeNull()
    expect(document.querySelector(".qq-tone-warn")).toBeNull()
    expect(screen.getByRole("button", { name: "All providers" })).toBeInTheDocument()
  })
})

describe("ProviderDetailPage account tabs", () => {
  function accountRow(
    accountKey: string,
    label: string,
    used: number,
    kind?: ProviderAccountKind,
    fixture?: string
  ): DisplayPluginState {
    const row = createPlugin({
      id: "claude",
      name: "Claude",
      dataLines: [
        {
          type: "progress",
          label: "Session",
          used,
          limit: 100,
          format: { kind: "percent" },
          resetsAt: isoFromNow(3600_000),
        },
      ],
      primaryCandidates: ["Session"],
    })
    return {
      ...row,
      accountKey,
      account: {
        id: accountKey,
        providerId: "claude",
        kind: kind ?? (accountKey === "claude" ? "default" : "folder"),
        displayLabel: label,
        enabled: true,
        fixture,
      },
      data: row.data
        ? {
            ...row.data,
            ...(accountKey === "claude"
              ? {}
              : { accountId: accountKey, accountLabel: label }),
          }
        : null,
    }
  }

  it("renders account tabs for sibling accounts and switches accounts", async () => {
    const onSelectAccount = vi.fn()
    const defaultRow = accountRow("claude", "Current login", 40)
    const workRow = accountRow("claude:abcd1234", "Work", 80)

    render(
      <ProviderDetailPage
        {...createProps({
          plugin: workRow,
          accounts: [defaultRow, workRow],
          onSelectAccount,
        })}
      />
    )

    const tablist = screen.getByRole("tablist", { name: "Claude accounts" })
    expect(tablist).toBeInTheDocument()
    const tabs = screen.getAllByRole("tab")
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Current login", "Work"])
    expect(tabs[0]).toHaveAttribute("aria-selected", "false")
    expect(tabs[1]).toHaveAttribute("aria-selected", "true")
    expect(tabs[0]).toHaveAttribute("title", "Current login")
    expect(tabs[0]).toHaveAttribute("tabindex", "-1")
    expect(tabs[1]).toHaveAttribute("tabindex", "0")
    const panel = screen.getByRole("tabpanel")
    expect(panel).toHaveAttribute("id", tabs[1]!.getAttribute("aria-controls"))
    expect(panel).toHaveAttribute("aria-labelledby", tabs[1]!.id)
    expect(panel).toHaveAttribute("tabindex", "0")
    expect(screen.getByText("20% left")).toBeInTheDocument()

    await userEvent.click(tabs[0]!)
    expect(onSelectAccount).toHaveBeenCalledWith("claude")
  })

  it("supports roving keyboard navigation and labels fixture tabs", async () => {
    const onSelectAccount = vi.fn()
    const defaultRow = accountRow("claude", "Current login", 40)
    const workRow = accountRow("claude:work", "Work", 80)
    const fixtureRow = accountRow(
      "claude:fixture",
      "Test account 2",
      95,
      "fixture",
      "claude-test-2"
    )

    render(
      <ProviderDetailPage
        {...createProps({
          plugin: workRow,
          accounts: [defaultRow, workRow, fixtureRow],
          onSelectAccount,
        })}
      />
    )

    const tabs = screen.getAllByRole("tab")
    expect(within(tabs[2]!).getByText("Test")).toBeInTheDocument()
    expect(tabs[2]).toHaveTextContent("Test account 2")
    expect(tabs[2]).toHaveAttribute("title", "Test account 2")

    tabs[1]!.focus()
    await userEvent.keyboard("{ArrowLeft}")
    expect(onSelectAccount).toHaveBeenLastCalledWith("claude")
    expect(tabs[0]).toHaveFocus()

    tabs[0]!.focus()
    await userEvent.keyboard("{End}")
    expect(onSelectAccount).toHaveBeenLastCalledWith("claude:fixture")
    expect(tabs[2]).toHaveFocus()

    tabs[2]!.focus()
    await userEvent.keyboard("{Home}")
    expect(onSelectAccount).toHaveBeenLastCalledWith("claude")
    expect(tabs[0]).toHaveFocus()

    tabs[0]!.focus()
    await userEvent.keyboard("{ArrowRight}")
    expect(onSelectAccount).toHaveBeenLastCalledWith("claude:work")
    expect(tabs[1]).toHaveFocus()

    tabs[0]!.focus()
    await userEvent.keyboard("{ArrowLeft}")
    expect(onSelectAccount).toHaveBeenLastCalledWith("claude:fixture")
    expect(tabs[2]).toHaveFocus()
  })

  it("does not render account tabs for a single account", () => {
    const defaultRow = accountRow("claude", "Current login", 40)
    render(
      <ProviderDetailPage
        {...createProps({ plugin: defaultRow, accounts: [defaultRow] })}
      />
    )
    expect(screen.queryByRole("tablist")).toBeNull()
    expect(screen.queryByRole("tabpanel")).toBeNull()
  })
})
