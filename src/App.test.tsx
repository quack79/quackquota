import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"

const state = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(() => false),
  setSizeMock: vi.fn(),
  onMovedMock: vi.fn(),
  onScaleChangedMock: vi.fn(),
  currentMonitorMock: vi.fn(),
  startBatchMock: vi.fn(),
  savePluginSettingsMock: vi.fn(),
  loadPluginSettingsMock: vi.fn(),
  loadAutoUpdateIntervalMock: vi.fn(),
  saveAutoUpdateIntervalMock: vi.fn(),
  loadThemeModeMock: vi.fn(),
  saveThemeModeMock: vi.fn(),
  loadDisplayModeMock: vi.fn(),
  saveDisplayModeMock: vi.fn(),
  loadResetTimerDisplayModeMock: vi.fn(),
  saveResetTimerDisplayModeMock: vi.fn(),
  loadMenubarIconStyleMock: vi.fn(),
  saveMenubarIconStyleMock: vi.fn(),
  loadMenubarMetricMock: vi.fn(),
  saveMenubarMetricMock: vi.fn(),
  migrateLegacyTraySettingsMock: vi.fn(),
  loadGlobalShortcutMock: vi.fn(),
  saveGlobalShortcutMock: vi.fn(),
  loadStartOnLoginMock: vi.fn(),
  saveStartOnLoginMock: vi.fn(),
  autostartEnableMock: vi.fn(),
  autostartDisableMock: vi.fn(),
  autostartIsEnabledMock: vi.fn(),
  renderTrayBarsIconMock: vi.fn(),
  renderTrayTemplateIconMock: vi.fn(),
  probeHandlers: null as null | { onResult: (output: any) => void; onBatchComplete: () => void },
  trayGetByIdMock: vi.fn(),
  traySetIconMock: vi.fn(),
  traySetIconAsTemplateMock: vi.fn(),
  traySetTitleMock: vi.fn(),
  traySetTooltipMock: vi.fn(),
  resolveResourceMock: vi.fn(),
}))

const updaterState = vi.hoisted(() => ({
  checkMock: vi.fn(async () => null),
  relaunchMock: vi.fn(async () => undefined),
}))

const eventState = vi.hoisted(() => {
  const handlers = new Map<string, (event: any) => void>()
  return {
    handlers,
    listenMock: vi.fn(async (eventName: string, handler: (event: any) => void) => {
      handlers.set(eventName, handler)
      return () => { handlers.delete(eventName) }
    }),
  }
})

vi.mock("@tauri-apps/api/core", () => ({
  invoke: state.invokeMock,
  isTauri: state.isTauriMock,
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: eventState.listenMock,
}))

vi.mock("@tauri-apps/api/tray", () => ({
  TrayIcon: {
    getById: state.trayGetByIdMock,
  },
}))

vi.mock("@tauri-apps/api/path", () => ({
  resolveResource: state.resolveResourceMock,
}))

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setSize: state.setSizeMock,
    onMoved: state.onMovedMock,
    onScaleChanged: state.onScaleChangedMock,
  }),
  PhysicalSize: class {
    width: number
    height: number
    constructor(width: number, height: number) {
      this.width = width
      this.height = height
    }
  },
  currentMonitor: state.currentMonitorMock,
}))

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: () => Promise.resolve("0.0.0-test"),
}))

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: updaterState.checkMock,
}))

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: updaterState.relaunchMock,
}))

vi.mock("@tauri-apps/plugin-autostart", () => ({
  enable: state.autostartEnableMock,
  disable: state.autostartDisableMock,
  isEnabled: state.autostartIsEnabledMock,
}))

vi.mock("@/lib/tray-bars-icon", async () => {
  const actual = await vi.importActual<typeof import("@/lib/tray-bars-icon")>("@/lib/tray-bars-icon")
  return {
    ...actual,
    getTrayIconSizePx: () => 36,
    renderTrayBarsIcon: state.renderTrayBarsIconMock,
    renderTrayTemplateIcon: state.renderTrayTemplateIconMock,
  }
})

vi.mock("@/hooks/use-probe-events", () => ({
  useProbeEvents: (handlers: { onResult: (output: any) => void; onBatchComplete: () => void }) => {
    state.probeHandlers = handlers
    return { startBatch: state.startBatchMock }
  },
}))

vi.mock("@/lib/settings", async () => {
  const actual = await vi.importActual<typeof import("@/lib/settings")>("@/lib/settings")
  return {
    ...actual,
    loadPluginSettings: state.loadPluginSettingsMock,
    savePluginSettings: state.savePluginSettingsMock,
    loadAutoUpdateInterval: state.loadAutoUpdateIntervalMock,
    saveAutoUpdateInterval: state.saveAutoUpdateIntervalMock,
    loadThemeMode: state.loadThemeModeMock,
    saveThemeMode: state.saveThemeModeMock,
    loadDisplayMode: state.loadDisplayModeMock,
    saveDisplayMode: state.saveDisplayModeMock,
    loadResetTimerDisplayMode: state.loadResetTimerDisplayModeMock,
    saveResetTimerDisplayMode: state.saveResetTimerDisplayModeMock,
    loadMenubarIconStyle: state.loadMenubarIconStyleMock,
    saveMenubarIconStyle: state.saveMenubarIconStyleMock,
    loadMenubarMetric: state.loadMenubarMetricMock,
    saveMenubarMetric: state.saveMenubarMetricMock,
    migrateLegacyTraySettings: state.migrateLegacyTraySettingsMock,
    loadGlobalShortcut: state.loadGlobalShortcutMock,
    saveGlobalShortcut: state.saveGlobalShortcutMock,
    loadStartOnLogin: state.loadStartOnLoginMock,
    saveStartOnLogin: state.saveStartOnLoginMock,
  }
})

vi.mock("@/lib/platform", () => ({ isMac: true, isWindows: false }))

import { App } from "@/App"
import { useAppPluginStore } from "@/stores/app-plugin-store"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"
import { useAppUiStore } from "@/stores/app-ui-store"

describe("App", () => {
  beforeEach(() => {
    useAppUiStore.getState().resetState()
    useAppPluginStore.getState().resetState()
    useAppPreferencesStore.getState().resetState()

    state.probeHandlers = null
    state.invokeMock.mockReset()
    state.isTauriMock.mockReset()
    state.isTauriMock.mockReturnValue(false)
    state.setSizeMock.mockReset()
    state.onMovedMock.mockReset()
    state.onMovedMock.mockResolvedValue(() => {})
    state.onScaleChangedMock.mockReset()
    state.onScaleChangedMock.mockResolvedValue(() => {})
    state.currentMonitorMock.mockReset()
    state.startBatchMock.mockReset()
    state.savePluginSettingsMock.mockReset()
    state.loadPluginSettingsMock.mockReset()
    state.loadAutoUpdateIntervalMock.mockReset()
    state.saveAutoUpdateIntervalMock.mockReset()
    state.loadThemeModeMock.mockReset()
    state.saveThemeModeMock.mockReset()
    state.loadDisplayModeMock.mockReset()
    state.saveDisplayModeMock.mockReset()
    state.loadResetTimerDisplayModeMock.mockReset()
    state.saveResetTimerDisplayModeMock.mockReset()
    state.loadMenubarIconStyleMock.mockReset()
    state.saveMenubarIconStyleMock.mockReset()
    state.loadMenubarMetricMock.mockReset()
    state.saveMenubarMetricMock.mockReset()
    state.migrateLegacyTraySettingsMock.mockReset()
    state.loadGlobalShortcutMock.mockReset()
    state.saveGlobalShortcutMock.mockReset()
    state.loadStartOnLoginMock.mockReset()
    state.saveStartOnLoginMock.mockReset()
    state.autostartEnableMock.mockReset()
    state.autostartDisableMock.mockReset()
    state.autostartIsEnabledMock.mockReset()
    state.renderTrayBarsIconMock.mockReset()
    state.renderTrayTemplateIconMock.mockReset()
    state.trayGetByIdMock.mockReset()
    state.traySetIconMock.mockReset()
    state.traySetIconAsTemplateMock.mockReset()
    state.traySetTitleMock.mockReset()
    state.traySetTooltipMock.mockReset()
    state.resolveResourceMock.mockReset()
    eventState.handlers.clear()
    eventState.listenMock.mockReset()
    updaterState.checkMock.mockReset()
    updaterState.relaunchMock.mockReset()
    updaterState.checkMock.mockResolvedValue(null)
    state.savePluginSettingsMock.mockResolvedValue(undefined)
    state.saveAutoUpdateIntervalMock.mockResolvedValue(undefined)
    state.loadThemeModeMock.mockResolvedValue("system")
    state.saveThemeModeMock.mockResolvedValue(undefined)
    state.loadDisplayModeMock.mockResolvedValue("left")
    state.saveDisplayModeMock.mockResolvedValue(undefined)
    state.loadResetTimerDisplayModeMock.mockResolvedValue("relative")
    state.saveResetTimerDisplayModeMock.mockResolvedValue(undefined)
    state.loadMenubarIconStyleMock.mockResolvedValue("provider")
    state.saveMenubarIconStyleMock.mockResolvedValue(undefined)
    state.loadMenubarMetricMock.mockResolvedValue("default")
    state.saveMenubarMetricMock.mockResolvedValue(undefined)
    state.migrateLegacyTraySettingsMock.mockResolvedValue(undefined)
    state.loadGlobalShortcutMock.mockResolvedValue(null)
    state.saveGlobalShortcutMock.mockResolvedValue(undefined)
    state.loadStartOnLoginMock.mockResolvedValue(false)
    state.saveStartOnLoginMock.mockResolvedValue(undefined)
    state.autostartEnableMock.mockResolvedValue(undefined)
    state.autostartDisableMock.mockResolvedValue(undefined)
    state.autostartIsEnabledMock.mockResolvedValue(false)
    state.renderTrayBarsIconMock.mockResolvedValue({})
    state.renderTrayTemplateIconMock.mockResolvedValue({})
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return 100
      },
    })
    state.currentMonitorMock.mockResolvedValue({ size: { height: 1000 } })
    state.startBatchMock.mockResolvedValue(["a"])
    state.trayGetByIdMock.mockResolvedValue({
      setIcon: state.traySetIconMock.mockResolvedValue(undefined),
      setIconAsTemplate: state.traySetIconAsTemplateMock.mockResolvedValue(undefined),
      setTitle: state.traySetTitleMock.mockResolvedValue(undefined),
      setTooltip: state.traySetTooltipMock.mockResolvedValue(undefined),
    })
    state.resolveResourceMock.mockResolvedValue("/resource/icons/tray-icon.png")
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        return [
          { id: "a", name: "Alpha", iconUrl: "icon-a", primaryProgressLabel: null, lines: [{ type: "text", label: "Now", scope: "overview" }] },
          { id: "b", name: "Beta", iconUrl: "icon-b", primaryProgressLabel: null, lines: [] },
        ]
      }
      return null
    })
    state.loadPluginSettingsMock.mockResolvedValue({ order: ["a"], disabled: [] })
    state.loadAutoUpdateIntervalMock.mockResolvedValue(15)
  })

  afterEach(() => {
    vi.useRealTimers()
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight
  })

  it("applies theme mode changes to document", async () => {
    const mq = {
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaQueryList
    const mmSpy = vi.spyOn(window, "matchMedia").mockReturnValue(mq)

    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])

    // Dark
    await userEvent.selectOptions(screen.getByLabelText("Theme"), "dark")
    expect(document.documentElement.classList.contains("dark")).toBe(true)

    // Light
    await userEvent.selectOptions(screen.getByLabelText("Theme"), "light")
    expect(document.documentElement.classList.contains("dark")).toBe(false)

    // Back to system should subscribe to matchMedia changes
    await userEvent.selectOptions(screen.getByLabelText("Theme"), "system")
    expect(mq.addEventListener).toHaveBeenCalled()

    mmSpy.mockRestore()
  })

  it("loads plugins, normalizes settings, and renders overview", async () => {
    state.isTauriMock.mockReturnValue(true)
    render(<App />)
    await waitFor(() => expect(state.invokeMock).toHaveBeenCalledWith("list_plugins"))
    await waitFor(() => expect(state.savePluginSettingsMock).toHaveBeenCalled())
    await waitFor(() => expect(state.migrateLegacyTraySettingsMock).toHaveBeenCalled())
    expect(screen.getByText("Alpha")).toBeInTheDocument()
    expect(state.setSizeMock).toHaveBeenCalled()
  })

  it("excludes fixture rows from the usage summary count and attention", async () => {
    const resetsAt = new Date(Date.now() + 3_600_000).toISOString()
    const fetchedAt = new Date().toISOString()
    state.loadPluginSettingsMock.mockResolvedValue({ order: ["a"], disabled: [] })
    state.invokeMock.mockImplementation(async (command: string) => {
      if (command === "list_plugins") {
        return [
          {
            id: "a",
            name: "Alpha",
            iconUrl: "icon-a",
            accountsSupported: true,
            lines: [{ type: "progress", label: "Session", scope: "overview" }],
            primaryCandidates: ["Session"],
          },
        ]
      }
      if (command === "list_accounts") {
        return [
          {
            id: "a",
            providerId: "a",
            kind: "default",
            displayLabel: "Current login",
            enabled: true,
          },
          {
            id: "a:work",
            providerId: "a",
            kind: "folder",
            displayLabel: "Work",
            configDir: "/tmp/a-work",
            enabled: true,
          },
          {
            id: "a:fixture",
            providerId: "a",
            kind: "fixture",
            displayLabel: "Test account 3",
            fixture: "a-test-3",
            enabled: true,
          },
        ]
      }
      if (command === "get_cached_usage") {
        return [
          {
            providerId: "a",
            displayName: "Alpha",
            lines: [
              {
                type: "progress",
                label: "Session",
                used: 40,
                limit: 100,
                format: { kind: "percent" },
                resetsAt,
              },
            ],
            fetchedAt,
          },
          {
            providerId: "a",
            displayName: "Alpha",
            accountId: "a:work",
            accountLabel: "Work",
            lines: [
              {
                type: "progress",
                label: "Session",
                used: 80,
                limit: 100,
                format: { kind: "percent" },
                resetsAt,
              },
            ],
            fetchedAt,
          },
          {
            providerId: "a",
            displayName: "Alpha",
            accountId: "a:fixture",
            accountLabel: "Test account 3",
            lines: [
              {
                type: "progress",
                label: "Session",
                used: 95,
                limit: 100,
                format: { kind: "percent" },
                resetsAt,
              },
            ],
            fetchedAt,
          },
        ]
      }
      return null
    })

    render(<App />)

    expect(await screen.findByText("2 accounts · All checked")).toBeInTheDocument()
    const fixtureRow = screen.getByRole("button", {
      name: /^Alpha, Test account 3, Test, Near limit/,
    })
    expect(within(fixtureRow).getByText("Test")).toBeInTheDocument()
  })

  it("uses a singular provider count for one non-fixture row", async () => {
    state.loadPluginSettingsMock.mockResolvedValue({ order: ["a"], disabled: [] })
    state.invokeMock.mockImplementation(async (command: string) => {
      if (command === "list_plugins") {
        return [
          {
            id: "a",
            name: "Alpha",
            iconUrl: "icon-a",
            lines: [],
            primaryCandidates: [],
          },
        ]
      }
      if (command === "list_accounts") {
        return [
          {
            id: "a",
            providerId: "a",
            kind: "default",
            displayLabel: "Current login",
            enabled: true,
          },
          {
            id: "a:fixture",
            providerId: "a",
            kind: "fixture",
            displayLabel: "Test account",
            fixture: "a-test",
            enabled: true,
          },
        ]
      }
      return null
    })

    render(<App />)

    expect(await screen.findByText("1 provider · All checked")).toBeInTheDocument()
  })

  it("keeps switch-required saved logins out of attention, errors, and cooldowns", async () => {
    const fetchedAt = new Date().toISOString()
    state.loadPluginSettingsMock.mockResolvedValue({ order: ["a"], disabled: [] })
    state.invokeMock.mockImplementation(async (command: string) => {
      if (command === "list_plugins") {
        return [
          {
            id: "a",
            name: "Alpha",
            iconUrl: "icon-a",
            accountsSupported: true,
            lines: [
              { type: "progress", label: "Session", scope: "overview" },
              { type: "progress", label: "Weekly", scope: "overview" },
            ],
            primaryCandidates: ["Session"],
            weeklyCandidate: "Weekly",
          },
        ]
      }
      if (command === "list_accounts") {
        return [
          {
            id: "a",
            providerId: "a",
            kind: "default",
            displayLabel: "Current login",
            enabled: true,
          },
        ]
      }
      if (command === "get_cached_usage") {
        return [
          {
            providerId: "a",
            displayName: "Alpha",
            lines: [
              { type: "badge", label: "Status", text: "Switch to this login to refresh" },
            ],
            fetchedAt,
          },
        ]
      }
      return null
    })

    render(<App />)

    expect(await screen.findByText("1 provider · All checked")).toBeInTheDocument()
    const row = screen.getByRole("button", {
      name: "Alpha, Needs switch, Paused, Switch to this login to refresh",
    })
    expect(row).toHaveClass("qq-tone-muted")
    expect(screen.getByText("Switch to this login to refresh")).toBeInTheDocument()
    expect(screen.queryByText(/Sign-in required|Update failed/)).toBeNull()
    expect(screen.queryByText(/^Last attempt/)).toBeNull()
    expect(screen.queryByText(/^Refresh in/)).toBeNull()
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull()
    expect(screen.getByRole("button", { name: "Refresh usage" })).toBeInTheDocument()
  })

  it("calls migrateLegacyTraySettings before loadMenubarIconStyle during bootstrap", async () => {
    state.isTauriMock.mockReturnValue(true)
    render(<App />)
    await waitFor(() => expect(state.migrateLegacyTraySettingsMock).toHaveBeenCalled())
    await waitFor(() => expect(state.loadMenubarIconStyleMock).toHaveBeenCalled())

    const migrateOrder = state.migrateLegacyTraySettingsMock.mock.invocationCallOrder[0]
    const loadOrder = state.loadMenubarIconStyleMock.mock.invocationCallOrder[0]
    expect(migrateOrder).toBeLessThan(loadOrder)
  })

  it("skips saving settings when already normalized", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
    render(<App />)
    await waitFor(() => expect(state.invokeMock).toHaveBeenCalledWith("list_plugins"))
    expect((await screen.findAllByText("Alpha")).length).toBeGreaterThan(0)
    expect(state.savePluginSettingsMock).not.toHaveBeenCalled()
  })

  it("handles probe results", async () => {
    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
    expect(state.probeHandlers).not.toBeNull()
    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "text", label: "Now", value: "Later" }],
    })
    state.probeHandlers?.onBatchComplete()
    await screen.findByText("Now")
  })

  it("updates tray icon on probe results when plugin has a primary progress", async () => {
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        return [
          {
            id: "a",
            name: "Alpha",
            iconUrl: "icon-a",
            primaryCandidates: ["Session"],
            lines: [{ type: "progress", label: "Session", scope: "overview" }],
          },
        ]
      }
      return null
    })
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a"], disabled: [] })

    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "progress", label: "Session", used: 50, limit: 100, format: { kind: "percent" } }],
    })

    await waitFor(() => expect(state.renderTrayBarsIconMock).toHaveBeenCalled())
    await waitFor(() => expect(state.traySetIconMock).toHaveBeenCalled())
  })

  it("renders first provider tray icon on launch before probe data", async () => {
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        return [
          {
            id: "a",
            name: "Alpha",
            iconUrl: "icon-a",
            primaryCandidates: ["Session"],
            lines: [{ type: "progress", label: "Session", scope: "overview" }],
          },
          {
            id: "b",
            name: "Beta",
            iconUrl: "icon-b",
            primaryCandidates: ["Session"],
            lines: [{ type: "progress", label: "Session", scope: "overview" }],
          },
        ]
      }
      return null
    })
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })

    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    await waitFor(() => expect(state.renderTrayBarsIconMock).toHaveBeenCalled())
    const firstCall = state.renderTrayBarsIconMock.mock.calls[0]?.[0]
    expect(firstCall.providerIconUrl).toBe("icon-a")
    await waitFor(() => expect(state.traySetTitleMock).toHaveBeenCalledWith("--%"))
  })

  it("bars style path passed to renderTrayBarsIcon when loadMenubarIconStyle returns bars", async () => {
    state.loadMenubarIconStyleMock.mockResolvedValue("bars")
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        return [
          {
            id: "a",
            name: "Alpha",
            iconUrl: "icon-a",
            primaryCandidates: ["Session"],
            lines: [{ type: "progress", label: "Session", scope: "overview" }],
          },
          {
            id: "b",
            name: "Beta",
            iconUrl: "icon-b",
            primaryCandidates: ["Session"],
            lines: [{ type: "progress", label: "Session", scope: "overview" }],
          },
        ]
      }
      return null
    })
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })

    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
    await waitFor(() => expect(state.renderTrayBarsIconMock).toHaveBeenCalled())

    const firstCallArgs = state.renderTrayBarsIconMock.mock.calls[0]
    expect(firstCallArgs).toBeDefined()
    const firstCall = firstCallArgs![0]
    expect(firstCall.style).toBe("bars")
    expect(firstCall.bars.length).toBeGreaterThanOrEqual(2)
  })

  it("donut style path passed to renderTrayBarsIcon and clears tray title", async () => {
    state.loadMenubarIconStyleMock.mockResolvedValue("donut")
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        return [
          {
            id: "a",
            name: "Alpha",
            iconUrl: "icon-a",
            primaryCandidates: ["Session"],
            lines: [{ type: "progress", label: "Session", scope: "overview" }],
          },
          {
            id: "b",
            name: "Beta",
            iconUrl: "icon-b",
            primaryCandidates: ["Session"],
            lines: [{ type: "progress", label: "Session", scope: "overview" }],
          },
        ]
      }
      return null
    })
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })

    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
    await waitFor(() => expect(state.renderTrayBarsIconMock).toHaveBeenCalled())

    const firstCallArgs = state.renderTrayBarsIconMock.mock.calls[0]
    expect(firstCallArgs).toBeDefined()
    const firstCall = firstCallArgs![0]
    expect(firstCall.style).toBe("donut")
    expect(firstCall.providerIconUrl).toBe("icon-a")
    expect(firstCall.percentText).toBeUndefined()

    await waitFor(() => expect(state.traySetTitleMock).toHaveBeenCalledWith(""))
    expect(state.traySetTitleMock).not.toHaveBeenCalledWith("--%")
  })

  it("renders percent text in tray icon when native title is unavailable", async () => {
    state.trayGetByIdMock.mockResolvedValueOnce({
      setIcon: state.traySetIconMock.mockResolvedValue(undefined),
      setIconAsTemplate: state.traySetIconAsTemplateMock.mockResolvedValue(undefined),
      setTooltip: state.traySetTooltipMock.mockResolvedValue(undefined),
    })

    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
    await waitFor(() => expect(state.renderTrayBarsIconMock).toHaveBeenCalled())

    const firstCall = state.renderTrayBarsIconMock.mock.calls[0]?.[0]
    expect(firstCall.percentText).toBe("--%")
    expect(state.traySetTitleMock).not.toHaveBeenCalled()
  })

  it("uses selected provider on detail view and keeps it on home/settings", async () => {
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        return [
          {
            id: "a",
            name: "Alpha",
            iconUrl: "icon-a",
            primaryCandidates: ["Session"],
            lines: [{ type: "progress", label: "Session", scope: "overview" }],
          },
          {
            id: "b",
            name: "Beta",
            iconUrl: "icon-b",
            primaryCandidates: ["Session"],
            lines: [{ type: "progress", label: "Session", scope: "overview" }],
          },
        ]
      }
      return null
    })
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })

    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "progress", label: "Session", used: 50, limit: 100, format: { kind: "percent" } }],
    })
    state.probeHandlers?.onResult({
      providerId: "b",
      displayName: "Beta",
      iconUrl: "icon-b",
      lines: [{ type: "progress", label: "Session", used: 30, limit: 100, format: { kind: "percent" } }],
    })

    await waitFor(() => expect(state.renderTrayBarsIconMock).toHaveBeenCalled())
    await userEvent.click(screen.getByRole("button", { name: /^Beta,/ }))

    await waitFor(() => {
      const latestCall = state.renderTrayBarsIconMock.mock.calls.at(-1)?.[0]
      expect(latestCall.providerIconUrl).toBe("icon-b")
    })
    await waitFor(() => expect(state.traySetTitleMock).toHaveBeenCalledWith("70%"))

    await userEvent.click(screen.getByRole("button", { name: "Usage" }))
    await waitFor(() => {
      const latestCall = state.renderTrayBarsIconMock.mock.calls.at(-1)?.[0]
      expect(latestCall.providerIconUrl).toBe("icon-b")
    })
    await waitFor(() => expect(state.traySetTitleMock).toHaveBeenCalledWith("70%"))

    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await waitFor(() => {
      const latestCall = state.renderTrayBarsIconMock.mock.calls.at(-1)?.[0]
      expect(latestCall.providerIconUrl).toBe("icon-b")
    })
    await waitFor(() => expect(state.traySetTitleMock).toHaveBeenCalledWith("70%"))
  })

  it("opens about from the footer and returns to usage on Escape", async () => {
    render(<App />)

    await userEvent.click(await screen.findByRole("button", { name: "About QuackQuota" }))
    await screen.findByRole("heading", { name: "About" })

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Usage" })).toBeInTheDocument()
    })
  })

  it("updates display mode in settings", async () => {
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])

    await userEvent.selectOptions(screen.getByLabelText("Allowance"), "used")
    expect(state.saveDisplayModeMock).toHaveBeenCalledWith("used")
  })

  it("settings UI persists menubar icon style change", async () => {
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])

    await userEvent.click(await screen.findByRole("button", { name: "Menu bar" }))
    expect(screen.getByText("Menu bar icon")).toBeVisible()
    const barsRadio = await screen.findByRole("radio", { name: "Bars" })
    await userEvent.click(barsRadio)
    expect(state.saveMenubarIconStyleMock).toHaveBeenCalledWith("bars")

    await waitFor(() => {
      const latestCall = state.renderTrayBarsIconMock.mock.calls.at(-1)?.[0]
      expect(latestCall).toBeDefined()
      expect(latestCall!.style).toBe("bars")
    })
  })

  it("settings UI persists donut menubar icon style change", async () => {
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])

    await userEvent.click(await screen.findByRole("button", { name: "Menu bar" }))
    expect(screen.getByText("Menu bar icon")).toBeVisible()
    const donutRadio = await screen.findByRole("radio", { name: "Donut" })
    await userEvent.click(donutRadio)
    expect(state.saveMenubarIconStyleMock).toHaveBeenCalledWith("donut")

    await waitFor(() => {
      const latestCall = state.renderTrayBarsIconMock.mock.calls.at(-1)?.[0]
      expect(latestCall).toBeDefined()
      expect(latestCall!.style).toBe("donut")
    })
  })

  it("settings UI persists menubar metric change and re-renders the tray", async () => {
    state.loadDisplayModeMock.mockResolvedValue("used")
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        return [
          {
            id: "a",
            name: "Alpha",
            iconUrl: "icon-a",
            primaryCandidates: ["Session"],
            weeklyCandidate: "Weekly",
            lines: [
              { type: "progress", label: "Session", scope: "overview" },
              { type: "progress", label: "Weekly", scope: "overview", period: "weekly" },
            ],
          },
        ]
      }
      return null
    })
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a"], disabled: [] })

    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [
        { type: "progress", label: "Session", used: 20, limit: 100, format: { kind: "percent" } },
        { type: "progress", label: "Weekly", used: 60, limit: 100, format: { kind: "percent" } },
      ],
    })

    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "Menu bar" }))

    await userEvent.selectOptions(screen.getByLabelText("Menu bar metric"), "weekly")
    expect(state.saveMenubarMetricMock).toHaveBeenCalledWith("weekly")

    await waitFor(() => {
      const latestCall = state.renderTrayBarsIconMock.mock.calls.at(-1)?.[0]
      expect(latestCall).toBeDefined()
      expect(latestCall!.bars?.[0]?.fraction).toBe(0.6)
    })
  })

  it("sends the mixed-tagged weekly tooltip to the tray", async () => {
    state.loadDisplayModeMock.mockResolvedValue("used")
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        return [
          {
            id: "claude",
            name: "Claude",
            iconUrl: "icon-claude",
            primaryCandidates: ["Session"],
            weeklyCandidate: "Weekly",
            lines: [
              { type: "progress", label: "Session", scope: "overview" },
              { type: "progress", label: "Weekly", scope: "overview" },
            ],
          },
          {
            id: "cursor",
            name: "Cursor",
            iconUrl: "icon-cursor",
            primaryCandidates: ["Credits"],
            lines: [{ type: "progress", label: "Credits", scope: "overview" }],
          },
        ]
      }
      return null
    })
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["claude", "cursor"], disabled: [] })

    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    state.probeHandlers?.onResult({
      providerId: "claude",
      displayName: "Claude",
      iconUrl: "icon-claude",
      lines: [
        { type: "progress", label: "Session", used: 20, limit: 100, format: { kind: "percent" } },
        { type: "progress", label: "Weekly", used: 42, limit: 100, format: { kind: "percent" } },
      ],
    })
    state.probeHandlers?.onResult({
      providerId: "cursor",
      displayName: "Cursor",
      iconUrl: "icon-cursor",
      lines: [{ type: "progress", label: "Credits", used: 55, limit: 100, format: { kind: "percent" } }],
    })

    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "Menu bar" }))
    await userEvent.selectOptions(screen.getByLabelText("Menu bar metric"), "weekly")

    // Cursor has no weekly line -> falls back to its primary, so the list is mixed
    // and every line gets a metric tag.
    await waitFor(() =>
      expect(state.traySetTooltipMock).toHaveBeenCalledWith(
        "QuackQuota\nClaude: 42% · Weekly\nCursor: 55% · Credits"
      )
    )
  })

  it("logs when saving display mode fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.saveDisplayModeMock.mockRejectedValueOnce(new Error("save display mode"))

    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])

    await userEvent.selectOptions(screen.getByLabelText("Allowance"), "used")
    await waitFor(() => expect(errorSpy).toHaveBeenCalled())

    errorSpy.mockRestore()
  })

  it("does not render legacy bar icon controls in settings", async () => {
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    expect(screen.queryByText("Bar Icon")).not.toBeInTheDocument()
    expect(screen.queryByText("Show percentage")).not.toBeInTheDocument()
  })

  it("shows provider not found when tray navigates to unknown view", async () => {
    state.isTauriMock.mockReturnValue(true)
    render(<App />)

    await waitFor(() => expect(eventState.listenMock).toHaveBeenCalled())
    const handler = eventState.handlers.get("tray:navigate")
    expect(handler).toBeTruthy()
    handler?.({ payload: "nope" })

    await screen.findByText("Provider not found")
  })

  it("hides the panel on Escape when running in Tauri", async () => {
    state.isTauriMock.mockReturnValue(true)
    render(<App />)

    await waitFor(() => expect(state.invokeMock).toHaveBeenCalledWith("list_plugins"))

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))

    await waitFor(() => expect(state.invokeMock).toHaveBeenCalledWith("hide_panel"))
  })

  it("toggles plugins in settings", async () => {
    // Use already-normalised settings so no init save fires (b is disabled
    // because "b" is not in DEFAULT_ENABLED_PLUGINS = ["claude","codex","cursor"])
    state.loadPluginSettingsMock.mockResolvedValue({ order: ["a", "b"], disabled: ["b"] })
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "Providers" }))
    // Re-query before each click: the Checkbox remounts on each toggle because
    // its key includes plugin.enabled, so the reference goes stale after click 1.
    await userEvent.click((await screen.findAllByRole("checkbox")).at(-1)!)
    expect(state.savePluginSettingsMock).toHaveBeenCalledTimes(1)
    await userEvent.click((await screen.findAllByRole("checkbox")).at(-1)!)
    expect(state.savePluginSettingsMock).toHaveBeenCalledTimes(2)
  })

  it("updates auto-update interval in settings", async () => {
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "System" }))
    await userEvent.selectOptions(screen.getByLabelText("Refresh interval"), "30")
    expect(state.saveAutoUpdateIntervalMock).toHaveBeenCalledWith(30)
  })

  it("logs when saving auto-update interval fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.saveAutoUpdateIntervalMock.mockRejectedValueOnce(new Error("save interval"))
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "System" }))
    await userEvent.selectOptions(screen.getByLabelText("Refresh interval"), "30")
    await waitFor(() => expect(errorSpy).toHaveBeenCalled())
    errorSpy.mockRestore()
  })

  it("updates start on login in settings", async () => {
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "System" }))
    await userEvent.click(screen.getByRole("checkbox", { name: "Start at login" }))
    expect(state.saveStartOnLoginMock).toHaveBeenCalledWith(true)
  })

  it("applies start on login state on startup in tauri", async () => {
    state.isTauriMock.mockReturnValue(true)
    state.loadStartOnLoginMock.mockResolvedValueOnce(true)
    state.autostartIsEnabledMock.mockResolvedValueOnce(false)

    render(<App />)

    await waitFor(() => expect(state.autostartIsEnabledMock).toHaveBeenCalled())
    await waitFor(() => expect(state.autostartEnableMock).toHaveBeenCalled())
    expect(state.autostartDisableMock).not.toHaveBeenCalled()
  })

  it("logs when saving start on login fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.saveStartOnLoginMock.mockRejectedValueOnce(new Error("save start on login failed"))

    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "System" }))
    await userEvent.click(screen.getByRole("checkbox", { name: "Start at login" }))

    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to save start on login:", expect.any(Error))
    )
    errorSpy.mockRestore()
  })

  it("logs when applying start on login setting fails on startup", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.isTauriMock.mockReturnValue(true)
    state.loadStartOnLoginMock.mockResolvedValueOnce(true)
    state.autostartIsEnabledMock.mockRejectedValueOnce(new Error("autostart status failed"))

    render(<App />)

    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to apply start on login setting:", expect.any(Error))
    )
    errorSpy.mockRestore()
  })

  it("logs when updating start on login fails from settings", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.isTauriMock.mockReturnValue(true)
    state.loadStartOnLoginMock.mockResolvedValueOnce(false)
    state.autostartIsEnabledMock
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("toggle failed"))

    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "System" }))
    await userEvent.click(screen.getByRole("checkbox", { name: "Start at login" }))

    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to update start on login:", expect.any(Error))
    )
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not update Start at login.")
    errorSpy.mockRestore()
  })

  it("logs when loading display mode fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.loadDisplayModeMock.mockRejectedValueOnce(new Error("load display mode"))

    render(<App />)
    await waitFor(() => expect(state.invokeMock).toHaveBeenCalledWith("list_plugins"))
    await waitFor(() => expect(errorSpy).toHaveBeenCalled())

    errorSpy.mockRestore()
  })

  it("logs error when loading menubar icon style fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.loadMenubarIconStyleMock.mockRejectedValueOnce(new Error("load menubar icon style failed"))

    render(<App />)
    await waitFor(() => expect(state.invokeMock).toHaveBeenCalledWith("list_plugins"))
    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to load menubar icon style:", expect.any(Error))
    )

    errorSpy.mockRestore()
  })

  it("logs when migrating legacy tray settings fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.migrateLegacyTraySettingsMock.mockRejectedValueOnce(new Error("migrate legacy tray"))

    render(<App />)
    await waitFor(() => expect(state.invokeMock).toHaveBeenCalledWith("list_plugins"))
    await waitFor(() => expect(errorSpy).toHaveBeenCalled())

    errorSpy.mockRestore()
  })

  it("logs when saving theme mode fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.saveThemeModeMock.mockRejectedValueOnce(new Error("save theme"))
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.selectOptions(screen.getByLabelText("Theme"), "light")
    await waitFor(() => expect(errorSpy).toHaveBeenCalled())
    errorSpy.mockRestore()
  })

  it("logs error when saving menubar icon style fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.saveMenubarIconStyleMock.mockRejectedValueOnce(new Error("save menubar icon style failed"))

    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "Menu bar" }))
    await userEvent.click(await screen.findByRole("radio", { name: "Bars" }))

    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to save menubar icon style:", expect.any(Error))
    )
    errorSpy.mockRestore()
  })

  it("retries a plugin from its detail page after an error", async () => {
    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "badge", label: "Error", text: "Bad" }],
    })
    await userEvent.click(await screen.findByRole("button", { name: /^Alpha, Update failed/ }))
    const retry = await screen.findByRole("button", { name: "Retry" })
    await userEvent.click(retry)
    expect(state.startBatchMock).toHaveBeenCalledWith(["a"])
  })

  it("shows onboarding when all plugins are disabled and enables a chosen provider", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: ["a", "b"] })
    render(<App />)
    await screen.findByText("Get your quotas in a row.")
    expect(screen.getByText("No providers connected")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "Choose providers" }))
    await userEvent.click(await screen.findByRole("checkbox", { name: "Alpha" }))
    await userEvent.click(screen.getByRole("button", { name: "Continue" }))

    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalledWith(["a"]))
    await waitFor(() =>
      expect(state.savePluginSettingsMock).toHaveBeenCalledWith({ order: ["a", "b"], disabled: ["b"] })
    )
  })

  it("handles plugin list load failure", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        throw new Error("boom")
      }
      return null
    })
    render(<App />)
    await waitFor(() => expect(errorSpy).toHaveBeenCalled())
    errorSpy.mockRestore()
  })

  it("handles initial batch failure", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.startBatchMock.mockRejectedValueOnce(new Error("fail"))
    render(<App />)
    await userEvent.click(await screen.findByRole("button", { name: /^Alpha, Update failed/ }))
    expect(await screen.findByText(/Failed to start probe/)).toBeInTheDocument()
    errorSpy.mockRestore()
  })


  it("handles enable toggle failures", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: ["b"] })
    state.startBatchMock
      .mockResolvedValueOnce(["a"])
      .mockRejectedValueOnce(new Error("enable fail"))
    state.savePluginSettingsMock.mockRejectedValueOnce(new Error("save fail"))
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "Providers" }))
    const checkboxes = await screen.findAllByRole("checkbox")
    const targetCheckbox = checkboxes[checkboxes.length - 1]
    await userEvent.click(targetCheckbox)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
    await waitFor(() => expect(errorSpy).toHaveBeenCalled())
    errorSpy.mockRestore()
  })

  it("enables disabled plugin and starts batch", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: ["b"] })
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "Providers" }))
    const checkboxes = await screen.findAllByRole("checkbox")
    const targetCheckbox = checkboxes[checkboxes.length - 1]
    await userEvent.click(targetCheckbox)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalledWith(["b"]))
  })

  it("uses fallback monitor sizing when monitor missing", async () => {
    state.isTauriMock.mockReturnValue(true)
    state.currentMonitorMock.mockResolvedValueOnce(null)
    render(<App />)
    await waitFor(() => expect(state.setSizeMock).toHaveBeenCalled())
  })

  it("caps the panel height to the monitor work area, not the full monitor", async () => {
    state.isTauriMock.mockReturnValue(true)
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return 5000
      },
    })
    // 1000px monitor with a 500px work area (e.g. a huge taskbar).
    state.currentMonitorMock.mockResolvedValue({
      size: { height: 1000 },
      workArea: { position: { x: 0, y: 0 }, size: { width: 1920, height: 500 } },
    })
    render(<App />)
    await waitFor(() => expect(state.setSizeMock).toHaveBeenCalled())
    const heights = state.setSizeMock.mock.calls.map(([size]) => (size as { height: number }).height)
    expect(Math.max(...heights)).toBeLessThanOrEqual(500 * 0.8 * window.devicePixelRatio)
  })

  it("resizes again via ResizeObserver callback", async () => {
    state.isTauriMock.mockReturnValue(true)
    const OriginalResizeObserver = globalThis.ResizeObserver
    const observeSpy = vi.fn()
    globalThis.ResizeObserver = class ResizeObserverImmediate {
      private cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe() {
        observeSpy()
        this.cb([], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    render(<App />)
    await waitFor(() => expect(observeSpy).toHaveBeenCalled())
    await waitFor(() => expect(state.setSizeMock).toHaveBeenCalled())

    globalThis.ResizeObserver = OriginalResizeObserver
  })

  it("logs resize failures", async () => {
    state.isTauriMock.mockReturnValue(true)
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.setSizeMock.mockRejectedValueOnce(new Error("size fail"))
    render(<App />)
    await waitFor(() => expect(errorSpy).toHaveBeenCalled())
    errorSpy.mockRestore()
  })

  it("logs when saving plugin order fails", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
    state.savePluginSettingsMock.mockRejectedValueOnce(new Error("save order"))
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "Providers" }))
    await userEvent.click(await screen.findByRole("button", { name: "Move Beta up" }))
    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to save plugin order:", expect.any(Error))
    )
    errorSpy.mockRestore()
  })

  it("handles reordering plugins", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "Providers" }))
    await userEvent.click(await screen.findByRole("button", { name: "Move Beta up" }))
    await waitFor(() =>
      expect(state.savePluginSettingsMock).toHaveBeenCalledWith({
        order: ["b", "a"],
        disabled: [],
      })
    )
  })

  it("switches to provider detail view when selecting a plugin", async () => {
    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    // Provide some data so detail view has content.
    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "text", label: "Now", value: "Later" }],
    })

    await userEvent.click(await screen.findByRole("button", { name: /^Alpha,/ }))

    // Detail view renders the provider's lines.
    await screen.findByText("Now")
  })

  it("switches views with Cmd+Up and Cmd+Down immediately after focus", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        return [
          { id: "a", name: "Alpha", iconUrl: "icon-a", primaryProgressLabel: null, lines: [{ type: "text", label: "Alpha line", scope: "overview" }] },
          { id: "b", name: "Beta", iconUrl: "icon-b", primaryProgressLabel: null, lines: [{ type: "text", label: "Beta line", scope: "overview" }] },
        ]
      }
      return null
    })

    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "text", label: "Alpha line", value: "A" }],
    })
    state.probeHandlers?.onResult({
      providerId: "b",
      displayName: "Beta",
      iconUrl: "icon-b",
      lines: [{ type: "text", label: "Beta line", value: "B" }],
    })

    await screen.findByText("Alpha line")
    await screen.findByText("Beta line")

    window.dispatchEvent(new Event("focus"))
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", metaKey: true }))

    await waitFor(() => {
      expect(screen.getByText("Alpha line")).toBeInTheDocument()
      expect(screen.queryByText("Beta line")).not.toBeInTheDocument()
    })

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", metaKey: true }))

    await waitFor(() => {
      expect(screen.getByText("Beta line")).toBeInTheDocument()
      expect(screen.queryByText("Alpha line")).not.toBeInTheDocument()
    })

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", metaKey: true }))

    await waitFor(() => {
      expect(screen.getByText("Alpha line")).toBeInTheDocument()
      expect(screen.queryByText("Beta line")).not.toBeInTheDocument()
    })

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", metaKey: true }))

    await waitFor(() => {
      expect(screen.getByText("Alpha line")).toBeInTheDocument()
      expect(screen.getByText("Beta line")).toBeInTheDocument()
    })
  })

  it("coalesces pending tray icon timers on multiple settings changes", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])

    // Toggle then reorder quickly (within debounce window) to force timer replacement.
    await userEvent.click(await screen.findByRole("button", { name: "Providers" }))
    const checkboxes = await screen.findAllByRole("checkbox")
    const pluginCheckbox = checkboxes[checkboxes.length - 1]
    await userEvent.click(pluginCheckbox)
    await userEvent.click(await screen.findByRole("button", { name: "Move Beta up" }))

    expect(state.savePluginSettingsMock).toHaveBeenCalledTimes(2)
  })

  it("logs when tray handle cannot be loaded", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.trayGetByIdMock.mockRejectedValueOnce(new Error("no tray"))
    render(<App />)
    await waitFor(() => expect(errorSpy).toHaveBeenCalled())
    errorSpy.mockRestore()
  })

  it("logs when tray gauge resource cannot be resolved", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.resolveResourceMock.mockRejectedValueOnce(new Error("no resource"))
    render(<App />)
    await waitFor(() => expect(errorSpy).toHaveBeenCalled())
    errorSpy.mockRestore()
  })

  it("logs error when retry plugin batch fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "badge", label: "Error", text: "Something failed" }],
    })
    await userEvent.click(await screen.findByRole("button", { name: /^Alpha, Update failed/ }))

    // Make startBatch reject on next call (the retry)
    state.startBatchMock.mockRejectedValueOnce(new Error("retry failed"))

    const retry = await screen.findByRole("button", { name: "Retry" })
    await userEvent.click(retry)

    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to retry plugin:", expect.any(Error))
    )
    errorSpy.mockRestore()
  })

  it("sets next update to null when changing interval with all plugins disabled", async () => {
    // All plugins disabled
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: ["a", "b"] })
    render(<App />)

    // Go to settings
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])

    await userEvent.click(await screen.findByRole("button", { name: "System" }))
    // Change interval - this triggers the else branch (enabledIds.length === 0)
    await userEvent.selectOptions(screen.getByLabelText("Refresh interval"), "30")

    expect(state.saveAutoUpdateIntervalMock).toHaveBeenCalledWith(30)
  })

  it("covers interval change branch when plugins exist", async () => {
    // This test ensures the interval change logic is exercised with enabled plugins
    // to cover the if branch (enabledIds.length > 0 sets nextAt)
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
    render(<App />)

    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])

    await userEvent.click(await screen.findByRole("button", { name: "System" }))
    // Change interval - this triggers the if branch (enabledIds.length > 0)
    await userEvent.selectOptions(screen.getByLabelText("Refresh interval"), "60")

    expect(state.saveAutoUpdateIntervalMock).toHaveBeenCalledWith(60)
  })

  it("fires auto-update interval and schedules next", async () => {
    vi.useFakeTimers()
    // Set a very short interval for testing (5 min = 300000ms)
    state.loadAutoUpdateIntervalMock.mockResolvedValueOnce(5)
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a"], disabled: [] })

    render(<App />)

    // Wait for initial setup
    await vi.waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    // Clear the initial batch call count
    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "text", label: "Now", value: "OK" }],
    })
    state.probeHandlers?.onBatchComplete()
    const initialCalls = state.startBatchMock.mock.calls.length

    // Advance time by 5 minutes to trigger the interval
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)

    // The interval should have fired, calling startBatch again
    await vi.waitFor(() =>
      expect(state.startBatchMock.mock.calls.length).toBeGreaterThan(initialCalls)
    )

    vi.useRealTimers()
  })

  it("logs error when auto-update batch fails", async () => {
    vi.useFakeTimers()
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    state.loadAutoUpdateIntervalMock.mockResolvedValueOnce(5)
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a"], disabled: [] })
    // First call succeeds (initial batch), subsequent calls fail
    state.startBatchMock
      .mockResolvedValueOnce(["a"])
      .mockRejectedValue(new Error("auto-update failed"))

    render(<App />)

    // Wait for initial batch
    await vi.waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "text", label: "Now", value: "OK" }],
    })
    state.probeHandlers?.onBatchComplete()

    // Advance time to trigger the interval (which will fail)
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)

    await vi.waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to start auto-update batch:", expect.any(Error))
    )

    errorSpy.mockRestore()
    vi.useRealTimers()
  })

  it("logs error when loading auto-update interval fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.loadAutoUpdateIntervalMock.mockRejectedValueOnce(new Error("load interval failed"))
    render(<App />)
    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to load auto-update interval:", expect.any(Error))
    )
    errorSpy.mockRestore()
  })

  it("logs error when loading theme mode fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.loadThemeModeMock.mockRejectedValueOnce(new Error("load theme failed"))
    render(<App />)
    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to load theme mode:", expect.any(Error))
    )
    errorSpy.mockRestore()
  })

  it("logs error when loading start on login fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.loadStartOnLoginMock.mockRejectedValueOnce(new Error("load start on login failed"))
    render(<App />)
    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to load start on login:", expect.any(Error))
    )
    errorSpy.mockRestore()
  })

  it("refreshes all enabled providers when clicking next update label", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "text", label: "Now", value: "OK" }],
    })
    state.probeHandlers?.onResult({
      providerId: "b",
      displayName: "Beta",
      iconUrl: "icon-b",
      lines: [],
    })
    await screen.findByRole("button", { name: /^Alpha,/ })
    await screen.findByRole("button", { name: /^Beta,/ })

    const initialCalls = state.startBatchMock.mock.calls.length
    const refreshButton = await screen.findByRole("button", { name: "Refresh usage" })
    await userEvent.click(refreshButton)

    await waitFor(() =>
      expect(state.startBatchMock.mock.calls.length).toBe(initialCalls + 1)
    )
    const lastCall = state.startBatchMock.mock.calls[state.startBatchMock.mock.calls.length - 1]
    expect(lastCall[0]).toEqual(["a", "b"])
  })

  it("ignores repeated refresh-all clicks while providers are already refreshing", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "text", label: "Now", value: "OK" }],
    })
    state.probeHandlers?.onResult({
      providerId: "b",
      displayName: "Beta",
      iconUrl: "icon-b",
      lines: [],
    })
    await screen.findByRole("button", { name: /^Alpha,/ })
    await screen.findByRole("button", { name: /^Beta,/ })

    const initialCalls = state.startBatchMock.mock.calls.length
    state.startBatchMock.mockImplementation(() => new Promise(() => {}))

    const refreshButton = await screen.findByRole("button", { name: "Refresh usage" })
    await userEvent.click(refreshButton)
    await userEvent.click(refreshButton)
    await userEvent.click(refreshButton)

    await waitFor(() =>
      expect(state.startBatchMock.mock.calls.length).toBe(initialCalls + 1)
    )
    const lastCall = state.startBatchMock.mock.calls[state.startBatchMock.mock.calls.length - 1]
    expect(lastCall[0]).toEqual(["a", "b"])
  })

  it("does not leak manual refresh cooldown state when refresh-all start fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a"], disabled: [] })
      render(<App />)
      await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
      state.probeHandlers?.onResult({
        providerId: "a",
        displayName: "Alpha",
        iconUrl: "icon-a",
        lines: [{ type: "text", label: "Now", value: "OK" }],
      })
      await screen.findByRole("button", { name: /^Alpha,/ })

      state.startBatchMock.mockRejectedValueOnce(new Error("refresh all failed"))
      const refreshButton = await screen.findByRole("button", { name: "Refresh usage" })
      await userEvent.click(refreshButton)

      await waitFor(() =>
        expect(errorSpy).toHaveBeenCalledWith("Failed to start refresh batch:", expect.any(Error))
      )
      expect(state.startBatchMock).toHaveBeenCalledTimes(2)
      await userEvent.click(await screen.findByRole("button", { name: /^Alpha, Stale/ }))
      await screen.findByText(/Failed to start probe/)
      await screen.findByRole("button", { name: "Retry" })

      // Simulate non-manual success after the failed refresh attempt.
      state.probeHandlers?.onResult({
        providerId: "a",
        displayName: "Alpha",
        iconUrl: "icon-a",
        lines: [{ type: "text", label: "Now", value: "OK" }],
      })
      await screen.findByText("Now")

      // If manual state leaked, cooldown would hide Retry here.
      state.probeHandlers?.onResult({
        providerId: "a",
        displayName: "Alpha",
        iconUrl: "icon-a",
        lines: [{ type: "badge", label: "Error", text: "Network error" }],
      })
      await screen.findByRole("button", { name: "Retry" })
    } finally {
      errorSpy.mockRestore()
    }
  })

  it("tracks manual refresh and clears cooldown flag on result", async () => {
    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "badge", label: "Error", text: "Network error" }],
    })
    await userEvent.click(await screen.findByRole("button", { name: /^Alpha, Update failed/ }))

    const retryButton = await screen.findByRole("button", { name: "Retry" })
    await userEvent.click(retryButton)

    // Simulate successful probe result after retry (isManual branch)
    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "text", label: "Now", value: "OK" }],
    })

    await screen.findByText("Now")
  })

  it("handles retry when plugin settings change to all disabled", async () => {
    // This test covers the resetAutoUpdateSchedule branch when enabledIds.length === 0
    // Setup: start with one plugin, show error, then disable it during retry flow

    // Use a mutable settings object we can modify
    let currentSettings = { order: ["a", "b"], disabled: ["b"] }
    state.loadPluginSettingsMock.mockImplementation(async () => currentSettings)
    state.savePluginSettingsMock.mockImplementation(async (newSettings) => {
      currentSettings = newSettings
    })

    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    // Show error state for plugin "a" and open its detail page
    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "badge", label: "Error", text: "Network error" }],
    })
    await userEvent.click(await screen.findByRole("button", { name: /^Alpha, Update failed/ }))

    // Find and prepare to click retry
    const retryButton = await screen.findByRole("button", { name: "Retry" })

    // Before clicking, disable "a" to make enabledIds.length === 0 when resetAutoUpdateSchedule runs
    // This simulates a race condition where settings change mid-action
    currentSettings = { order: ["a", "b"], disabled: ["a", "b"] }

    await userEvent.click(retryButton)

    // The retry should still work (startBatch called) but resetAutoUpdateSchedule
    // should hit the enabledIds.length === 0 branch
    expect(state.startBatchMock).toHaveBeenCalledWith(["a"])
  })

  it("clears global shortcut via clear button and invokes update_global_shortcut with null", async () => {
    // Start with shortcut enabled
    state.loadGlobalShortcutMock.mockResolvedValueOnce("CommandOrControl+Shift+U")

    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "System" }))

    // The shortcut should be displayed
    await screen.findByText(/Cmd \+ Shift \+ U/i)

    // Find and click the clear button (X icon)
    const clearButton = await screen.findByRole("button", { name: /clear shortcut/i })
    await userEvent.click(clearButton)

    // Clearing should save null and invoke update_global_shortcut with null
    await waitFor(() => expect(state.saveGlobalShortcutMock).toHaveBeenCalledWith(null))
    await waitFor(() =>
      expect(state.invokeMock).toHaveBeenCalledWith("update_global_shortcut", {
        shortcut: null,
      })
    )
  })

  it("loads global shortcut from settings on startup", async () => {
    state.loadGlobalShortcutMock.mockResolvedValueOnce("CommandOrControl+Shift+O")

    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "System" }))

    // The shortcut should be displayed (formatted version)
    await screen.findByText(/Cmd \+ Shift \+ O/i)
  })

  it("shows placeholder when no shortcut is set", async () => {
    state.loadGlobalShortcutMock.mockResolvedValueOnce(null)

    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "System" }))

    // Should show the placeholder text (appears twice: as main text and as hint)
    const placeholders = await screen.findAllByText(/Click to set/i)
    expect(placeholders.length).toBeGreaterThan(0)
  })

  it("logs error when loading global shortcut fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    state.loadGlobalShortcutMock.mockRejectedValueOnce(new Error("load shortcut failed"))

    render(<App />)
    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to load global shortcut:", expect.any(Error))
    )

    errorSpy.mockRestore()
  })

  it("logs error when saving global shortcut fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    // Start with a shortcut so we can clear it
    state.loadGlobalShortcutMock.mockResolvedValueOnce("CommandOrControl+Shift+U")
    state.saveGlobalShortcutMock.mockRejectedValueOnce(new Error("save shortcut failed"))

    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "System" }))

    // Clear the shortcut to trigger save
    const clearButton = await screen.findByRole("button", { name: /clear shortcut/i })
    await userEvent.click(clearButton)

    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to save global shortcut:", expect.any(Error))
    )

    errorSpy.mockRestore()
  })

  it("logs error when update_global_shortcut invoke fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    // Start with a shortcut so we can clear it
    state.loadGlobalShortcutMock.mockResolvedValueOnce("CommandOrControl+Shift+U")
    state.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_plugins") {
        return [
          { id: "a", name: "Alpha", iconUrl: "icon-a", primaryProgressLabel: null, lines: [] },
        ]
      }
      if (cmd === "update_global_shortcut") {
        throw new Error("shortcut registration failed")
      }
      return null
    })

    render(<App />)
    const settingsButtons = await screen.findAllByRole("button", { name: "Settings" })
    await userEvent.click(settingsButtons[0])
    await userEvent.click(await screen.findByRole("button", { name: "System" }))

    // Clear the shortcut to trigger invoke
    const clearButton = await screen.findByRole("button", { name: /clear shortcut/i })
    await userEvent.click(clearButton)

    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith("Failed to update global shortcut:", expect.any(Error))
    )

    errorSpy.mockRestore()
  })

  it("queues a follow-up tray update when render is in-flight", async () => {
    vi.useFakeTimers()

    try {
      let resolveFirstRender: ((value: unknown) => void) | null = null
      const firstRender = new Promise<unknown>((resolve) => {
        resolveFirstRender = resolve
      })

      state.invokeMock.mockImplementationOnce(async (cmd: string) => {
        if (cmd === "list_plugins") {
          return [
            {
              id: "a",
              name: "Alpha",
              iconUrl: "icon-a",
              primaryCandidates: ["Session"],
              lines: [{ type: "progress", label: "Session", scope: "overview" }],
            },
          ]
        }
        return null
      })
      state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a"], disabled: [] })
      state.renderTrayBarsIconMock
        .mockReturnValueOnce(firstRender)
        .mockResolvedValueOnce({})

      render(<App />)
      await vi.waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
      await vi.waitFor(() => expect(state.trayGetByIdMock).toHaveBeenCalled())
      await vi.waitFor(() => expect(state.renderTrayBarsIconMock).toHaveBeenCalledTimes(1))

      state.probeHandlers?.onResult({
        providerId: "a",
        displayName: "Alpha",
        iconUrl: "icon-a",
        lines: [{ type: "progress", label: "Session", used: 20, limit: 100, format: { kind: "percent" } }],
      })
      await vi.advanceTimersByTimeAsync(600)
      expect(state.renderTrayBarsIconMock).toHaveBeenCalledTimes(1)

      resolveFirstRender?.({})
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(1)
      await vi.waitFor(() => expect(state.renderTrayBarsIconMock).toHaveBeenCalledTimes(2))
    } finally {
      vi.useRealTimers()
    }
  })

  it("waits for tray resource before initial provider tray update", async () => {
    let resolveResourcePath: ((value: string) => void) | null = null
    state.resolveResourceMock.mockReturnValueOnce(new Promise<string>((resolve) => {
      resolveResourcePath = resolve
    }))

    render(<App />)
    await waitFor(() => expect(state.trayGetByIdMock).toHaveBeenCalled())
    expect(state.traySetIconMock).not.toHaveBeenCalled()

    resolveResourcePath?.("/resource/icons/tray-icon.png")

    await waitFor(() => expect(state.traySetIconMock).toHaveBeenCalledWith({}))
    expect(state.traySetIconAsTemplateMock).toHaveBeenCalledWith(true)
    expect(state.traySetTitleMock).toHaveBeenCalledWith("--%")
  })

  it("restores the idle menu-bar icon from the bundled template resource", async () => {
    state.resolveResourceMock.mockImplementation(async (name: string) => `/resource/${name}`)
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: ["a", "b"] })

    render(<App />)

    await waitFor(() =>
      expect(state.traySetIconMock).toHaveBeenCalledWith(
        "/resource/icons/tray-icon-template.png"
      )
    )
    expect(state.traySetIconAsTemplateMock).toHaveBeenCalledWith(true)
    expect(state.renderTrayTemplateIconMock).not.toHaveBeenCalled()
  })

  it("clears pending tray timer on unmount", async () => {
    vi.useFakeTimers()

    try {
      state.invokeMock.mockImplementationOnce(async (cmd: string) => {
        if (cmd === "list_plugins") {
          return [
            {
              id: "a",
              name: "Alpha",
              iconUrl: "icon-a",
              primaryCandidates: ["Session"],
              lines: [{ type: "progress", label: "Session", scope: "overview" }],
            },
          ]
        }
        return null
      })
      state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a"], disabled: [] })

      const { unmount } = render(<App />)
      await vi.waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

      state.renderTrayBarsIconMock.mockClear()
      state.probeHandlers?.onResult({
        providerId: "a",
        displayName: "Alpha",
        iconUrl: "icon-a",
        lines: [{ type: "progress", label: "Session", used: 30, limit: 100, format: { kind: "percent" } }],
      })

      unmount()
      await vi.advanceTimersByTimeAsync(600)

      expect(state.renderTrayBarsIconMock).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("disables the header refresh with a cooldown countdown while keeping footer refresh available when another provider is eligible", async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date("2026-02-02T00:00:00.000Z"))
      state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
      render(<App />)
      await vi.waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

      await act(async () => {
        state.probeHandlers?.onResult({
          providerId: "a",
          displayName: "Alpha",
          iconUrl: "icon-a",
          lines: [{ type: "text", label: "Now", value: "A" }],
        })
        state.probeHandlers?.onResult({
          providerId: "b",
          displayName: "Beta",
          iconUrl: "icon-b",
          lines: [{ type: "text", label: "Now", value: "B" }],
        })
      })

      fireEvent.click(screen.getByRole("button", { name: /^Beta,/ }))
      expect(screen.getByRole("heading", { name: "Beta" })).toBeInTheDocument()

      const headerRefresh = screen.getByRole("button", { name: "Refresh provider" })
      expect(headerRefresh).toBeEnabled()
      fireEvent.click(headerRefresh)
      await vi.waitFor(() =>
        expect(state.startBatchMock).toHaveBeenCalledWith(undefined, ["b"])
      )
      expect(screen.getByRole("button", { name: "Refresh provider" })).toBeDisabled()

      await act(async () => {
        state.probeHandlers?.onResult({
          providerId: "b",
          displayName: "Beta",
          iconUrl: "icon-b",
          lines: [{ type: "text", label: "Now", value: "B" }],
        })
      })

      const coolingHeader = screen.getByRole("button", {
        name: /^Refresh provider · Available in /,
      })
      expect(coolingHeader).toBeDisabled()
      expect(coolingHeader).toHaveAttribute("title", "Available in 5m 0s")

      fireEvent.click(screen.getByRole("button", { name: "Usage" }))
      expect(screen.getByRole("heading", { name: "Usage" })).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Refresh usage" })).toBeEnabled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("disables footer Refresh with a ticking countdown when every provider is cooling down", async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date("2026-02-02T00:00:00.000Z"))
      state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a"], disabled: [] })
      render(<App />)
      await vi.waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

      await act(async () => {
        state.probeHandlers?.onResult({
          providerId: "a",
          displayName: "Alpha",
          iconUrl: "icon-a",
          lines: [{ type: "text", label: "Now", value: "A" }],
        })
      })

      fireEvent.click(screen.getByRole("button", { name: "Refresh usage" }))
      await act(async () => {
        state.probeHandlers?.onResult({
          providerId: "a",
          displayName: "Alpha",
          iconUrl: "icon-a",
          lines: [{ type: "text", label: "Now", value: "A" }],
        })
      })

      const refresh = screen.getByRole("button", { name: "Refresh usage · Available in 5m 0s" })
      expect(refresh).toBeDisabled()
      expect(screen.getByText("Refresh in 5m 0s")).toBeInTheDocument()

      const callsBefore = state.startBatchMock.mock.calls.length
      fireEvent.click(refresh)
      expect(state.startBatchMock.mock.calls.length).toBe(callsBefore)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(65_000)
      })
      expect(screen.getByRole("button", { name: "Refresh usage · Available in 3m 55s" })).toBeDisabled()
      expect(screen.getByText("Refresh in 3m 55s")).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it("resets scroll on provider detail and restores scroll and row focus on back", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "text", label: "Now", value: "A" }],
    })
    state.probeHandlers?.onResult({
      providerId: "b",
      displayName: "Beta",
      iconUrl: "icon-b",
      lines: [{ type: "text", label: "Now", value: "B" }],
    })

    const betaRow = await screen.findByRole("button", { name: /^Beta,/ })
    await screen.findByRole("button", { name: /^Alpha,/ })
    const body = document.querySelector<HTMLElement>(".qq-body")
    expect(body).not.toBeNull()
    body!.scrollTop = 201

    await userEvent.click(betaRow)
    await screen.findByRole("heading", { name: "Beta" })
    expect(body!.scrollTop).toBe(0)

    await userEvent.click(screen.getByRole("button", { name: "Usage" }))
    await screen.findByRole("heading", { name: "Usage" })
    expect(body!.scrollTop).toBe(201)
    const restoredRow = document.querySelector<HTMLElement>('[data-quota-provider="b"]')
    expect(restoredRow).not.toBeNull()
    await waitFor(() => expect(restoredRow).toHaveFocus())
  })

  it("keeps restored row focus and scrolls it into view after the Escape animation frame runs", async () => {
    const pendingFrames: FrameRequestCallback[] = []
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      pendingFrames.push(callback)
      return pendingFrames.length
    })
    const scrollIntoView = vi.fn()
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    try {
      state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
      render(<App />)
      await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

      state.probeHandlers?.onResult({
        providerId: "a",
        displayName: "Alpha",
        iconUrl: "icon-a",
        lines: [{ type: "text", label: "Now", value: "A" }],
      })
      state.probeHandlers?.onResult({
        providerId: "b",
        displayName: "Beta",
        iconUrl: "icon-b",
        lines: [{ type: "text", label: "Now", value: "B" }],
      })

      const betaRow = await screen.findByRole("button", { name: /^Beta,/ })
      await userEvent.click(betaRow)
      await screen.findByRole("heading", { name: "Beta" })

      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))
      })
      await screen.findByRole("heading", { name: "Usage" })
      await act(async () => {
        for (const callback of pendingFrames.splice(0)) callback(16)
      })

      const restoredRow = document.querySelector<HTMLElement>('[data-quota-provider="b"]')
      expect(restoredRow).not.toBeNull()
      expect(restoredRow).toHaveFocus()
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" })
    } finally {
      rafSpy.mockRestore()
      if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView
      else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })

  it("scrolls the restored provider row into view when keyboard view cycling returns to Usage", async () => {
    const scrollIntoView = vi.fn()
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    try {
      state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
      render(<App />)
      await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

      state.probeHandlers?.onResult({
        providerId: "a",
        displayName: "Alpha",
        iconUrl: "icon-a",
        lines: [{ type: "text", label: "Now", value: "A" }],
      })
      state.probeHandlers?.onResult({
        providerId: "b",
        displayName: "Beta",
        iconUrl: "icon-b",
        lines: [{ type: "text", label: "Now", value: "B" }],
      })
      await screen.findByRole("button", { name: /^Beta,/ })
      const body = document.querySelector<HTMLElement>(".qq-body")
      expect(body).not.toBeNull()
      body!.scrollTop = 300

      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", metaKey: true, cancelable: true }))
      })
      await screen.findByRole("heading", { name: "Beta" })

      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", metaKey: true, cancelable: true }))
      })
      await screen.findByRole("heading", { name: "Alpha" })

      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", metaKey: true, cancelable: true }))
      })
      await screen.findByRole("heading", { name: "Usage" })
      const restoredRow = document.querySelector<HTMLElement>('[data-quota-provider="a"]')
      expect(restoredRow).not.toBeNull()
      await waitFor(() => expect(restoredRow).toHaveFocus())
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" })
    } finally {
      if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView
      else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })

  it("falls back to focusing the view title when the originating provider row is gone", async () => {
    state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a", "b"], disabled: [] })
    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())

    state.probeHandlers?.onResult({
      providerId: "a",
      displayName: "Alpha",
      iconUrl: "icon-a",
      lines: [{ type: "text", label: "Now", value: "A" }],
    })
    state.probeHandlers?.onResult({
      providerId: "b",
      displayName: "Beta",
      iconUrl: "icon-b",
      lines: [{ type: "text", label: "Now", value: "B" }],
    })

    await userEvent.click(await screen.findByRole("button", { name: /^Beta,/ }))
    await screen.findByRole("heading", { name: "Beta" })

    act(() => {
      useAppPluginStore.setState({
        pluginSettings: { order: ["a", "b"], disabled: ["b"] },
      })
    })

    await waitFor(() => expect(screen.getByRole("heading", { name: "Usage" })).toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole("heading", { name: "Usage" })).toHaveFocus())
  })

  it("resets scroll between non-home routes and restores home scroll with title focus on Escape", async () => {
    render(<App />)
    await waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
    const body = document.querySelector<HTMLElement>(".qq-body")
    expect(body).not.toBeNull()
    body!.scrollTop = 120

    await userEvent.click(screen.getByRole("button", { name: "About QuackQuota" }))
    await screen.findByRole("heading", { name: "About" })
    expect(body!.scrollTop).toBe(0)

    body!.scrollTop = 77
    await userEvent.click(screen.getByRole("button", { name: "What's new" }))
    await screen.findByRole("heading", { name: "Changelog" })
    expect(body!.scrollTop).toBe(0)

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))
    await waitFor(() => expect(screen.getByRole("heading", { name: "Usage" })).toBeInTheDocument())
    expect(body!.scrollTop).toBe(120)
    await waitFor(() => expect(screen.getByRole("heading", { name: "Usage" })).toHaveFocus())
  })

  it("updates tray icon without requestAnimationFrame (regression test for hidden panel)", async () => {
    vi.useFakeTimers()
    const originalRaf = window.requestAnimationFrame
    try {
      const rafSpy = vi.fn()
      window.requestAnimationFrame = rafSpy

      state.invokeMock.mockImplementationOnce(async (cmd: string) => {
        if (cmd === "list_plugins") {
          return [
            {
              id: "a",
              name: "Alpha",
              iconUrl: "icon-a",
              primaryProgressLabel: "Session",
              lines: [{ type: "progress", label: "Session", scope: "overview" }],
            },
          ]
        }
        return null
      })
      state.loadPluginSettingsMock.mockResolvedValueOnce({ order: ["a"], disabled: [] })

      render(<App />)
      await vi.waitFor(() => expect(state.startBatchMock).toHaveBeenCalled())
      await vi.waitFor(() => expect(state.trayGetByIdMock).toHaveBeenCalled())

      state.traySetIconMock.mockClear()

      state.probeHandlers?.onResult({
        providerId: "a",
        displayName: "Alpha",
        iconUrl: "icon-a",
        lines: [{ type: "progress", label: "Session", used: 50, limit: 100, format: { kind: "percent" } }],
      })

      await vi.advanceTimersByTimeAsync(600)

      expect(rafSpy).not.toHaveBeenCalled()
      expect(state.traySetIconMock).toHaveBeenCalled()
    } finally {
      window.requestAnimationFrame = originalRaf
      vi.useRealTimers()
    }
  })
})
