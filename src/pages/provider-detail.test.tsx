import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock, openUrlMock, gbpState } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  openUrlMock: vi.fn(),
  gbpState: {
    quote: null as { rate: number; date: string; fetchedAt: number } | null,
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
      return { quote: gbpState.quote, loading: false, failed: false }
    },
  }
})

import { ProviderDetailPage, type ProviderDetailPageProps } from "@/pages/provider-detail"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import type { MetricLine } from "@/lib/plugin-types"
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
    lastManualRefreshAt: null,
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
    onOpenSettings: vi.fn(),
    ...overrides,
  }
}

const isoFromNow = (ms: number) => new Date(NOW + ms).toISOString()

describe("ProviderDetailPage", () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(false)
    openUrlMock.mockReset()
    openUrlMock.mockResolvedValue(undefined)
    gbpState.quote = null
    gbpState.enabled = false
    useAppPreferencesStore.getState().resetState()
  })

  it("shows not found when plugin missing", () => {
    render(<ProviderDetailPage {...createProps()} />)
    expect(screen.getByText("Provider not found")).toBeInTheDocument()
  })

  it("renders primary and weekly windows with pace, reset, chart, more lines, and links", async () => {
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
    expect(screen.getByText("GBP conversion unavailable; showing USD.")).toBeInTheDocument()

    gbpState.quote = { rate: 0.8, date: "2026-12-19", fetchedAt: NOW }
    rerender(<ProviderDetailPage {...createProps({ plugin })} />)
    expect(screen.getByText("≈ £14.74")).toBeInTheDocument()
    expect(screen.queryByText("GBP conversion unavailable; showing USD.")).not.toBeInTheDocument()
    expect(screen.getByText("≈ £9.26")).toBeInTheDocument()
  })

  it.each(["openrouter", "cheaperinference"])("renders API key settings for %s", async (id) => {
    const plugin = createPlugin({ id, name: id })
    render(<ProviderDetailPage {...createProps({ plugin })} />)

    expect(screen.getByText("API keys are saved in Windows Credential Manager.")).toBeInTheDocument()
    expect(screen.getByLabelText("API key")).toBeInTheDocument()
    expect(await screen.findByRole("button", { name: "Save key" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "All providers" })).toBeInTheDocument()
  })

  it("shows loading and no-reading states when no lines exist yet", () => {
    const loadingPlugin = createPlugin({ loading: true })
    const { rerender } = render(<ProviderDetailPage {...createProps({ plugin: loadingPlugin })} />)
    expect(screen.getByRole("status")).toHaveTextContent("Loading usage…")

    const emptyPlugin = createPlugin({})
    rerender(<ProviderDetailPage {...createProps({ plugin: emptyPlugin })} />)
    expect(screen.getByText(/No reading yet\./)).toBeInTheDocument()
  })
})
