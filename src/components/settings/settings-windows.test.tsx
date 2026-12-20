import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/platform", () => ({ isWindows: true, isMac: false }))

import { SettingsPage } from "@/pages/settings"

describe("SettingsPage on Windows", () => {
  it("hides the menubar icon picker and shows the tray hint", async () => {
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

    await userEvent.click(screen.getByRole("button", { name: "Tray" }))
    expect(screen.queryByRole("radiogroup", { name: "Menu bar icon style" })).toBeNull()
    expect(screen.queryByText("Menu bar icon")).toBeNull()
    expect(screen.getByLabelText("Tray metric")).toBeInTheDocument()
    expect(screen.getByLabelText("Current tray reading: 70%")).toBeInTheDocument()
    expect(screen.getByText("Tray tooltip")).toBeInTheDocument()
    expect(
      screen.getByText(
        "On Windows the tray icon stays the QuackQuota mark; hover shows enabled provider readings."
      )
    ).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "System" }))
    expect(screen.getByRole("checkbox", { name: "Start with Windows" })).toBeInTheDocument()
    expect(screen.getByText("Open QuackQuota in the notification area.")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "Display" }))
    expect(screen.getByText("Follow Windows or choose a theme.")).toBeInTheDocument()
  })
})
