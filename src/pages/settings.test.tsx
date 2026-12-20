import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import type { ComponentProps } from "react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  saveBalanceCurrency,
  saveKeepWindowOpen,
  saveRowDensity,
} from "@/lib/settings"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"

vi.mock("@/lib/settings", async (original) => ({
  ...(await original<typeof import("@/lib/settings")>()),
  saveBalanceCurrency: vi.fn(),
  saveRowDensity: vi.fn(),
  saveKeepWindowOpen: vi.fn(),
}))

vi.mock("@/lib/platform", () => ({ isMac: true, isWindows: false }))

import { SettingsPage } from "@/pages/settings"

function createProps(
  overrides: Partial<ComponentProps<typeof SettingsPage>> = {}
): ComponentProps<typeof SettingsPage> {
  return {
    plugins: [
      { id: "a", name: "Alpha", enabled: true, iconUrl: "/alpha.svg", brandColor: "#336699" },
      { id: "b", name: "Beta", enabled: false, iconUrl: "/beta.svg" },
      { id: "c", name: "Gamma", enabled: true, iconUrl: "/gamma.svg" },
    ],
    onReorder: vi.fn(),
    onToggle: vi.fn(),
    autoUpdateInterval: 15 as const,
    onAutoUpdateIntervalChange: vi.fn(),
    themeMode: "system" as const,
    onThemeModeChange: vi.fn(),
    displayMode: "used" as const,
    onDisplayModeChange: vi.fn(),
    resetTimerDisplayMode: "relative" as const,
    onResetTimerDisplayModeChange: vi.fn(),
    timeFormatMode: "auto" as const,
    onTimeFormatModeChange: vi.fn(),
    menubarIconStyle: "provider" as const,
    onMenubarIconStyleChange: vi.fn(),
    menubarMetric: "default" as const,
    onMenubarMetricChange: vi.fn(),
    traySettingsPreview: {
      bars: [{ id: "a", fraction: 0.7 }],
      providerBars: [{ id: "a", fraction: 0.7 }],
      providerIconUrl: "icon-a",
      providerPercentText: "70%",
    },
    globalShortcut: null,
    onGlobalShortcutChange: vi.fn(),
    startOnLogin: false,
    onStartOnLoginChange: vi.fn(),
    onShowAbout: vi.fn(),
    onOpenDiagnostics: vi.fn(),
    ...overrides,
  }
}

async function openTab(name: "Display" | "Providers" | "Menu bar" | "System") {
  await userEvent.click(screen.getByRole("button", { name }))
}

beforeEach(() => {
  useAppPreferencesStore.getState().resetState()
  vi.mocked(saveBalanceCurrency).mockResolvedValue(undefined)
  vi.mocked(saveRowDensity).mockResolvedValue(undefined)
  vi.mocked(saveKeepWindowOpen).mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
})

describe("SettingsPage tabs", () => {
  it("shows Display first and switches between tabs", async () => {
    render(<SettingsPage {...createProps()} />)

    const displayTab = screen.getByRole("button", { name: "Display" })
    const providersTab = screen.getByRole("button", { name: "Providers" })
    const menuBarTab = screen.getByRole("button", { name: "Menu bar" })
    const systemTab = screen.getByRole("button", { name: "System" })
    expect(displayTab).toHaveAttribute("aria-pressed", "true")
    expect(providersTab).toHaveAttribute("aria-pressed", "false")
    expect(screen.getByLabelText("Theme")).toBeInTheDocument()

    await openTab("Providers")
    expect(providersTab).toHaveAttribute("aria-pressed", "true")
    expect(displayTab).toHaveAttribute("aria-pressed", "false")
    expect(screen.getByRole("searchbox", { name: "Find a provider" })).toBeInTheDocument()
    expect(screen.queryByLabelText("Theme")).toBeNull()

    await openTab("Menu bar")
    expect(menuBarTab).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByLabelText("Menu bar metric")).toBeInTheDocument()

    await openTab("System")
    expect(systemTab).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByLabelText("Refresh interval")).toBeInTheDocument()

    await openTab("Display")
    expect(displayTab).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByLabelText("Theme")).toBeInTheDocument()
  })
})

describe("SettingsPage Display tab", () => {
  it("changes theme mode", async () => {
    const onThemeModeChange = vi.fn()
    render(<SettingsPage {...createProps({ onThemeModeChange })} />)

    expect(screen.getByText("Follow macOS or choose a theme.")).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText("Theme"), "dark")
    expect(onThemeModeChange).toHaveBeenCalledWith("dark")
  })

  it("changes allowance display mode", async () => {
    const onDisplayModeChange = vi.fn()
    render(<SettingsPage {...createProps({ onDisplayModeChange })} />)

    const select = screen.getByLabelText("Allowance")
    expect(select).toHaveValue("used")
    await userEvent.selectOptions(select, "left")
    expect(onDisplayModeChange).toHaveBeenCalledWith("left")
  })

  it("changes reset labels between countdown and clock time", async () => {
    const onResetTimerDisplayModeChange = vi.fn()
    render(<SettingsPage {...createProps({ onResetTimerDisplayModeChange })} />)

    const select = screen.getByLabelText("Reset labels")
    expect(select).toHaveValue("relative")
    expect(screen.getByRole("option", { name: "Countdown" })).toBeInTheDocument()
    expect(screen.getByRole("option", { name: "Clock time" })).toBeInTheDocument()
    await userEvent.selectOptions(select, "absolute")
    expect(onResetTimerDisplayModeChange).toHaveBeenCalledWith("absolute")
  })

  it("changes clock format with System label for auto", async () => {
    const onTimeFormatModeChange = vi.fn()
    render(<SettingsPage {...createProps({ onTimeFormatModeChange })} />)

    const select = screen.getByLabelText("Clock format")
    expect(select).toHaveValue("auto")
    expect(within(select).getByRole("option", { name: "System" })).toBeInTheDocument()
    expect(within(select).getByRole("option", { name: "12-hour" })).toBeInTheDocument()
    expect(within(select).getByRole("option", { name: "24-hour" })).toBeInTheDocument()
    await userEvent.selectOptions(select, "12h")
    expect(onTimeFormatModeChange).toHaveBeenCalledWith("12h")
    await userEvent.selectOptions(select, "24h")
    expect(onTimeFormatModeChange).toHaveBeenCalledWith("24h")
  })

  it("saves row density optimistically", async () => {
    const { promise, resolve: resolveSave } = Promise.withResolvers<void>()
    vi.mocked(saveRowDensity).mockReturnValue(promise)
    render(<SettingsPage {...createProps()} />)

    await userEvent.selectOptions(screen.getByLabelText("Row density"), "compact")
    expect(useAppPreferencesStore.getState().rowDensity).toBe("compact")
    expect(saveRowDensity).toHaveBeenCalledWith("compact")
    resolveSave()
    await waitFor(() => expect(screen.getByLabelText("Row density")).toBeEnabled())
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("reverts row density and reports an error when saving fails", async () => {
    vi.mocked(saveRowDensity).mockRejectedValue(new Error("storage error"))
    render(<SettingsPage {...createProps()} />)

    await userEvent.selectOptions(screen.getByLabelText("Row density"), "compact")
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save row density.")
    expect(useAppPreferencesStore.getState().rowDensity).toBe("comfortable")
    expect(screen.getByLabelText("Row density")).toHaveValue("comfortable")
  })

  it("saves balance currency from the Display tab", async () => {
    render(<SettingsPage {...createProps()} />)

    const select = screen.getByLabelText("Balance currency")
    expect(select).toHaveValue("USD")
    await userEvent.selectOptions(select, "GBP")
    expect(saveBalanceCurrency).toHaveBeenCalledWith("GBP")
    await waitFor(() => expect(useAppPreferencesStore.getState().balanceCurrency).toBe("GBP"))
    expect(select).toHaveValue("GBP")
  })
})

describe("SettingsPage Providers tab", () => {
  it("filters providers case-insensitively by name", async () => {
    render(<SettingsPage {...createProps()} />)
    await openTab("Providers")

    const search = screen.getByRole("searchbox", { name: "Find a provider" })
    await userEvent.type(search, "be")
    expect(screen.getByRole("checkbox", { name: "Beta" })).toBeInTheDocument()
    expect(screen.queryByRole("checkbox", { name: "Alpha" })).toBeNull()
    expect(screen.queryByRole("checkbox", { name: "Gamma" })).toBeNull()

    await userEvent.clear(search)
    await userEvent.type(search, "zzz")
    expect(screen.getByText("No matching providers")).toBeInTheDocument()
  })

  it("toggles a provider and mutes disabled provider names", async () => {
    const onToggle = vi.fn()
    render(<SettingsPage {...createProps({ onToggle })} />)
    await openTab("Providers")

    expect(screen.getByText("Beta")).toHaveClass("text-qq-muted")
    expect(screen.getByText("Alpha")).not.toHaveClass("text-qq-muted")
    await userEvent.click(screen.getByRole("checkbox", { name: "Alpha" }))
    expect(onToggle).toHaveBeenCalledWith("a")
  })

  it("reorders providers with up and down buttons and disables the ends", async () => {
    const onReorder = vi.fn()
    render(<SettingsPage {...createProps({ onReorder })} />)
    await openTab("Providers")

    expect(screen.getByRole("button", { name: "Move Alpha up" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Move Gamma down" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Move Beta up" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "Move Beta down" })).toBeEnabled()

    await userEvent.click(screen.getByRole("button", { name: "Move Beta up" }))
    expect(onReorder).toHaveBeenCalledWith(["b", "a", "c"])
  })

  it("moves providers down", async () => {
    const onReorder = vi.fn()
    render(<SettingsPage {...createProps({ onReorder })} />)
    await openTab("Providers")

    await userEvent.click(screen.getByRole("button", { name: "Move Beta down" }))
    expect(onReorder).toHaveBeenCalledWith(["a", "c", "b"])
  })
})

describe("SettingsPage menu bar tab", () => {
  it("renders menu bar icon style picker and updates the style", async () => {
    const onMenubarIconStyleChange = vi.fn()
    render(<SettingsPage {...createProps({ onMenubarIconStyleChange })} />)
    await openTab("Menu bar")

    expect(screen.getByText("Menu bar icon")).toBeInTheDocument()
    expect(screen.getByText("What shows in the menu bar")).toBeInTheDocument()
    expect(screen.getByRole("radio", { name: "Plugin" })).toHaveAttribute("aria-checked", "true")
    await userEvent.click(screen.getByRole("radio", { name: "Donut" }))
    expect(onMenubarIconStyleChange).toHaveBeenCalledWith("donut")
    await userEvent.click(screen.getByRole("radio", { name: "Bars" }))
    expect(onMenubarIconStyleChange).toHaveBeenCalledWith("bars")
  })

  it("updates the menu bar metric", async () => {
    const onMenubarMetricChange = vi.fn()
    render(<SettingsPage {...createProps({ onMenubarMetricChange })} />)
    await openTab("Menu bar")

    const select = screen.getByLabelText("Menu bar metric")
    expect(select).toHaveValue("default")
    expect(screen.getByRole("option", { name: "Primary" })).toBeInTheDocument()
    expect(screen.getByRole("option", { name: "Weekly" })).toBeInTheDocument()
    expect(screen.getByText("Prefer weekly when a provider reports it.")).toBeInTheDocument()
    await userEvent.selectOptions(select, "weekly")
    expect(onMenubarMetricChange).toHaveBeenCalledWith("weekly")
  })

  it("shows the current menu bar reading and tooltip hint", async () => {
    render(<SettingsPage {...createProps()} />)
    await openTab("Menu bar")

    expect(screen.getByLabelText("Current menu bar reading: 70%")).toBeInTheDocument()
    expect(screen.getByText("Menu bar tooltip")).toBeInTheDocument()
    expect(
      screen.getByText("Hover the menu bar icon to see enabled provider readings.")
    ).toBeInTheDocument()
  })
})

describe("SettingsPage System tab", () => {
  it("updates the refresh interval", async () => {
    const onAutoUpdateIntervalChange = vi.fn()
    render(<SettingsPage {...createProps({ onAutoUpdateIntervalChange })} />)
    await openTab("System")

    const select = screen.getByLabelText("Refresh interval")
    expect(select).toHaveValue("15")
    expect(screen.getByText("Continues while the panel is closed.")).toBeInTheDocument()
    expect(screen.getByRole("option", { name: "1 hour" })).toBeInTheDocument()
    await userEvent.selectOptions(select, "30")
    expect(onAutoUpdateIntervalChange).toHaveBeenCalledWith(30)
  })

  it("renders the panel shortcut row", async () => {
    render(<SettingsPage {...createProps()} />)
    await openTab("System")

    expect(screen.getByText("Panel shortcut")).toBeInTheDocument()
    expect(
      screen.getByText("Show panel from anywhere. Press Escape while recording to clear.")
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Click to set/i })).toBeInTheDocument()
  })

  it("toggles start at login", async () => {
    const onStartOnLoginChange = vi.fn()
    render(<SettingsPage {...createProps({ onStartOnLoginChange })} />)
    await openTab("System")

    expect(screen.getByText("Open QuackQuota in the menu bar at login.")).toBeInTheDocument()
    const checkbox = screen.getByRole("checkbox", { name: "Start at login" })
    expect(checkbox).not.toBeChecked()
    await userEvent.click(checkbox)
    expect(onStartOnLoginChange).toHaveBeenCalledWith(true)
  })

  it("saves keep window open and reflects the new state", async () => {
    const { promise, resolve: resolveSave } = Promise.withResolvers<void>()
    vi.mocked(saveKeepWindowOpen).mockReturnValue(promise)
    render(<SettingsPage {...createProps()} />)
    await openTab("System")

    const button = screen.getByRole("button", { name: "Keep window open" })
    expect(button).toHaveAttribute("aria-pressed", "false")
    expect(button).toHaveTextContent("Off")
    await userEvent.click(button)
    expect(button).toBeDisabled()
    expect(saveKeepWindowOpen).toHaveBeenCalledWith(true)
    resolveSave()
    await waitFor(() => expect(useAppPreferencesStore.getState().keepWindowOpen).toBe(true))
    expect(button).toHaveAttribute("aria-pressed", "true")
    expect(button).toHaveTextContent("On")
    expect(button).toBeEnabled()
  })

  it("reports keep window open save failures", async () => {
    vi.mocked(saveKeepWindowOpen).mockRejectedValue(new Error("storage error"))
    render(<SettingsPage {...createProps()} />)
    await openTab("System")

    const button = screen.getByRole("button", { name: "Keep window open" })
    await userEvent.click(button)
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save keep-open setting."
    )
    expect(useAppPreferencesStore.getState().keepWindowOpen).toBe(false)
    expect(button).toHaveAttribute("aria-pressed", "false")
    expect(button).toHaveTextContent("Off")
  })

  it("opens diagnostics and about from the System tab", async () => {
    const onOpenDiagnostics = vi.fn()
    const onShowAbout = vi.fn()
    render(<SettingsPage {...createProps({ onOpenDiagnostics, onShowAbout })} />)
    await openTab("System")

    expect(screen.getByText("Log path and where to change the log level.")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "View" }))
    expect(onOpenDiagnostics).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole("button", { name: "About QuackQuota" }))
    expect(onShowAbout).toHaveBeenCalledTimes(1)
  })
})

describe("SettingsPage provider accounts", () => {
  it("shows the Accounts section only for providers that support accounts", async () => {
    render(
      <SettingsPage
        {...createProps({
          plugins: [
            {
              id: "claude",
              name: "Claude",
              enabled: true,
              iconUrl: "/claude.svg",
              accountsSupported: true,
            },
            { id: "beta", name: "Beta", enabled: true, iconUrl: "/beta.svg" },
          ],
          accounts: [
            {
              id: "claude",
              providerId: "claude",
              kind: "default",
              displayLabel: "Current login",
              enabled: true,
            },
          ],
          onAddAccount: vi.fn(),
          onUpdateAccount: vi.fn(),
          onRemoveAccount: vi.fn(),
          onCaptureAccount: vi.fn(),
          onDiscoverAccounts: vi.fn(),
        })}
      />
    )
    await openTab("Providers")
    await userEvent.click(screen.getByText("Accounts"))

    expect(screen.getByText("Accounts")).toBeInTheDocument()
    expect(
      screen.getByRole("group", { name: "Claude accounts" })
    ).toBeInTheDocument()
    expect(screen.queryByRole("group", { name: "Beta accounts" })).toBeNull()
  })

  it("wires provider account actions through to SettingsPage", async () => {
    const onCaptureAccount = vi.fn().mockResolvedValue(undefined)
    render(
      <SettingsPage
        {...createProps({
          plugins: [
            {
              id: "claude",
              name: "Claude",
              enabled: true,
              iconUrl: "/claude.svg",
              accountsSupported: true,
            },
          ],
          accounts: [],
          onCaptureAccount,
        })}
      />
    )
    await openTab("Providers")
    await userEvent.click(screen.getByText("Accounts"))
    await userEvent.click(
      screen.getByRole("button", { name: "Save current login" })
    )
    expect(onCaptureAccount).toHaveBeenCalledWith("claude")
  })
})
