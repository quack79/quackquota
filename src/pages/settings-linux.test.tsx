import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/platform", () => ({ isWindows: false, isMac: false }))

import { SettingsPage } from "@/pages/settings"

describe("SettingsPage on Linux", () => {
  it("keeps tray copy instead of macOS menu-bar copy", async () => {
    render(
      <SettingsPage
        plugins={[{ id: "a", name: "Alpha", enabled: true }]}
        onReorder={vi.fn()}
        onToggle={vi.fn()}
        autoUpdateInterval={15}
        onAutoUpdateIntervalChange={vi.fn()}
        themeMode="system"
        onThemeModeChange={vi.fn()}
        displayMode="used"
        onDisplayModeChange={vi.fn()}
        resetTimerDisplayMode="relative"
        onResetTimerDisplayModeChange={vi.fn()}
        timeFormatMode="auto"
        onTimeFormatModeChange={vi.fn()}
        menubarIconStyle="provider"
        onMenubarIconStyleChange={vi.fn()}
        menubarMetric="default"
        onMenubarMetricChange={vi.fn()}
        traySettingsPreview={{
          bars: [],
          providerBars: [],
          providerPercentText: "70%",
        }}
        globalShortcut={null}
        onGlobalShortcutChange={vi.fn()}
        startOnLogin={false}
        onStartOnLoginChange={vi.fn()}
        onShowAbout={vi.fn()}
        onOpenDiagnostics={vi.fn()}
      />
    )

    expect(screen.getByRole("button", { name: "Tray" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Menu bar" })).toBeNull()
    expect(screen.getByText("Follow Windows or choose a theme.")).toBeInTheDocument()
    expect(screen.queryByText("Follow macOS or choose a theme.")).toBeNull()

    await userEvent.click(screen.getByRole("button", { name: "Tray" }))
    expect(screen.queryByRole("radiogroup", { name: "Menu bar icon style" })).toBeNull()
    expect(screen.getByLabelText("Tray metric")).toBeInTheDocument()
    expect(screen.queryByLabelText("Menu bar metric")).toBeNull()
    expect(screen.getByText("Tray tooltip")).toBeInTheDocument()
    expect(screen.queryByText("Menu bar tooltip")).toBeNull()

    await userEvent.click(screen.getByRole("button", { name: "System" }))
    expect(screen.getByRole("checkbox", { name: "Start with Windows" })).toBeInTheDocument()
    expect(screen.queryByRole("checkbox", { name: "Start at login" })).toBeNull()
  })
})
