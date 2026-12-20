import { act, fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const {
  overviewPageMock,
  providerDetailPageMock,
  settingsPageMock,
  aboutPageMock,
  changelogPageMock,
  diagnosticsPageMock,
} = vi.hoisted(() => ({
  overviewPageMock: vi.fn(),
  settingsPageMock: vi.fn(),
  providerDetailPageMock: vi.fn(),
  aboutPageMock: vi.fn(),
  changelogPageMock: vi.fn(),
  diagnosticsPageMock: vi.fn(),
}))

vi.mock("@/pages/overview", () => ({
  OverviewPage: (props: {
    onSelectProvider: (id: string) => void
    onOpenSettings: () => void
  }) => {
    overviewPageMock(props)
    return (
      <div data-testid="overview-page">
        <button onClick={() => props.onSelectProvider("codex")}>select-codex</button>
        <button onClick={props.onOpenSettings}>open-settings</button>
      </div>
    )
  },
}))

vi.mock("@/pages/settings", () => ({
  SettingsPage: (props: { onShowAbout: () => void; onOpenDiagnostics: () => void }) => {
    settingsPageMock(props)
    return (
      <div data-testid="settings-page">
        <button onClick={props.onShowAbout}>show-about</button>
        <button onClick={props.onOpenDiagnostics}>open-diagnostics</button>
      </div>
    )
  },
}))

vi.mock("@/pages/provider-detail", () => ({
  ProviderDetailPage: (props: {
    onRetry?: (credentialsChanged?: boolean) => void
    onBack?: () => void
  }) => {
    providerDetailPageMock(props)
    return (
      <div data-testid="provider-detail-page">
        {props.onRetry ? (
          <>
            <button onClick={() => props.onRetry?.()}>retry-provider</button>
            <button onClick={() => props.onRetry?.(true)}>retry-provider-credentials</button>
          </>
        ) : null}
        <button onClick={props.onBack}>back-to-usage</button>
      </div>
    )
  },
}))

vi.mock("@/pages/about", () => ({
  AboutPage: (props: { onShowChangelog: () => void }) => {
    aboutPageMock(props)
    return (
      <div data-testid="about-page">
        <button onClick={props.onShowChangelog}>show-changelog</button>
      </div>
    )
  },
}))

vi.mock("@/pages/changelog", () => ({
  ChangelogPage: (props: { onShowAbout: () => void }) => {
    changelogPageMock(props)
    return (
      <div data-testid="changelog-page">
        <button onClick={props.onShowAbout}>changelog-about</button>
      </div>
    )
  },
}))

vi.mock("@/pages/diagnostics", () => ({
  DiagnosticsPage: () => {
    diagnosticsPageMock()
    return <div data-testid="diagnostics-page" />
  },
}))

import { AppContent, type AppContentProps } from "@/components/app/app-content"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"
import { useAppUiStore } from "@/stores/app-ui-store"

const settingsPlugins = [
  { id: "codex", name: "Codex", enabled: true, iconUrl: "/codex.svg" },
]

const displayPlugins = [
  {
    meta: {
      id: "codex",
      name: "Codex",
      iconUrl: "/codex.svg",
      brandColor: "#000000",
      lines: [],
      primaryCandidates: [],
    },
    data: null,
    loading: false,
    error: null,
    lastManualRefreshAt: null,
    lastUpdatedAt: null,
  },
]

function createProps(): AppContentProps {
  return {
    displayPlugins,
    settingsPlugins,
    selectedPlugin: displayPlugins[0]!,
    version: "1.2.3",
    updateStatus: { status: "idle" },
    onCheckForUpdates: vi.fn(),
    onRetryPlugin: vi.fn(),
    onReorder: vi.fn(),
    onToggle: vi.fn(),
    onSetEnabled: vi.fn(),
    onOpenSettings: vi.fn(),
    onAutoUpdateIntervalChange: vi.fn(),
    onThemeModeChange: vi.fn(),
    onDisplayModeChange: vi.fn(),
    onResetTimerDisplayModeChange: vi.fn(),
    onResetTimerDisplayModeToggle: vi.fn(),
    onTimeFormatModeChange: vi.fn(),
    onMenubarIconStyleChange: vi.fn(),
    onMenubarMetricChange: vi.fn(),
    traySettingsPreview: { bars: [], providerBars: [], providerPercentText: "--%" },
    onGlobalShortcutChange: vi.fn(),
    onStartOnLoginChange: vi.fn(),
  }
}

describe("AppContent", () => {
  beforeEach(() => {
    overviewPageMock.mockReset()
    settingsPageMock.mockReset()
    providerDetailPageMock.mockReset()
    aboutPageMock.mockReset()
    changelogPageMock.mockReset()
    diagnosticsPageMock.mockReset()
    useAppUiStore.getState().resetState()
    useAppPreferencesStore.getState().resetState()
  })

  it("renders overview page with derived and action props for home view", () => {
    const props = createProps()
    useAppPreferencesStore.getState().setDisplayMode("used")
    useAppPreferencesStore.getState().setResetTimerDisplayMode("absolute")
    useAppPreferencesStore.getState().setTimeFormatMode("24h")
    render(<AppContent {...props} />)

    expect(screen.getByTestId("overview-page")).toBeInTheDocument()
    expect(overviewPageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        plugins: displayPlugins,
        allPlugins: settingsPlugins,
        onSetEnabled: props.onSetEnabled,
        onOpenSettings: props.onOpenSettings,
        onRetryPlugin: props.onRetryPlugin,
        displayMode: "used",
        resetTimerDisplayMode: "absolute",
        timeFormatMode: "24h",
      })
    )

    fireEvent.click(screen.getByRole("button", { name: "select-codex" }))
    expect(useAppUiStore.getState().activeView).toBe("codex")

    act(() => useAppUiStore.getState().setActiveView("home"))
    fireEvent.click(screen.getByRole("button", { name: "open-settings" }))
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it("renders settings page and wires about and diagnostics callbacks", () => {
    const props = createProps()
    useAppUiStore.getState().setActiveView("settings")
    render(<AppContent {...props} />)

    expect(screen.getByTestId("settings-page")).toBeInTheDocument()
    expect(settingsPageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        plugins: settingsPlugins,
        onReorder: props.onReorder,
        onToggle: props.onToggle,
      })
    )

    fireEvent.click(screen.getByRole("button", { name: "show-about" }))
    expect(useAppUiStore.getState().activeView).toBe("about")

    act(() => useAppUiStore.getState().setActiveView("settings"))
    fireEvent.click(screen.getByRole("button", { name: "open-diagnostics" }))
    expect(useAppUiStore.getState().activeView).toBe("diagnostics")
  })

  it("renders about, changelog, and diagnostics pages for their views", () => {
    const props = createProps()

    useAppUiStore.getState().setActiveView("about")
    const { rerender } = render(<AppContent {...props} />)
    expect(screen.getByTestId("about-page")).toBeInTheDocument()
    expect(aboutPageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        version: "1.2.3",
        updateStatus: { status: "idle" },
        onCheckForUpdates: props.onCheckForUpdates,
      })
    )
    fireEvent.click(screen.getByRole("button", { name: "show-changelog" }))
    expect(useAppUiStore.getState().activeView).toBe("changelog")

    rerender(<AppContent {...props} />)
    expect(screen.getByTestId("changelog-page")).toBeInTheDocument()
    expect(changelogPageMock).toHaveBeenCalledWith(
      expect.objectContaining({ version: "1.2.3" })
    )
    fireEvent.click(screen.getByRole("button", { name: "changelog-about" }))
    expect(useAppUiStore.getState().activeView).toBe("about")

    useAppUiStore.getState().setActiveView("diagnostics")
    rerender(<AppContent {...props} />)
    expect(screen.getByTestId("diagnostics-page")).toBeInTheDocument()
    expect(diagnosticsPageMock).toHaveBeenCalled()
  })

  it("passes retry and back callbacks for provider detail view without settings routing", () => {
    const props = createProps()
    useAppUiStore.getState().setActiveView("codex")
    render(<AppContent {...props} />)

    fireEvent.click(screen.getByRole("button", { name: "retry-provider" }))
    fireEvent.click(screen.getByRole("button", { name: "retry-provider-credentials" }))

    const detailProps = providerDetailPageMock.mock.calls[0]![0]
    expect(detailProps).toEqual(
      expect.objectContaining({
        plugin: displayPlugins[0],
        onRetry: expect.any(Function),
        onBack: expect.any(Function),
      })
    )
    expect(detailProps).not.toHaveProperty("onOpenSettings")
    expect(props.onRetryPlugin).toHaveBeenNthCalledWith(1, "codex")
    expect(props.onRetryPlugin).toHaveBeenNthCalledWith(2, "codex", true)

    fireEvent.click(screen.getByRole("button", { name: "back-to-usage" }))
    expect(useAppUiStore.getState().activeView).toBe("home")
  })
})

describe("AppContent accounts wiring", () => {
  const defaultRow = displayPlugins[0]!
  const extraRow = {
    ...defaultRow,
    accountKey: "codex:abcd1234",
    account: {
      id: "codex:abcd1234",
      providerId: "codex",
      kind: "folder",
      displayLabel: "Work",
      configDir: "C:\\work\\.codex",
      enabled: true,
    },
  }

  it("passes sibling accounts and account selection to the detail page", () => {
    const props = {
      ...createProps(),
      displayPlugins: [defaultRow, extraRow],
      selectedPlugin: extraRow,
    }
    useAppUiStore.getState().setActiveView("codex:abcd1234")
    render(<AppContent {...props} />)

    const detailProps = providerDetailPageMock.mock.calls[0]![0]
    expect(detailProps.plugin).toBe(extraRow)
    expect(detailProps.accounts).toEqual([defaultRow, extraRow])

    detailProps.onSelectAccount("codex")
    expect(useAppUiStore.getState().activeView).toBe("codex")

    detailProps.onRetry()
    expect(props.onRetryPlugin).toHaveBeenCalledWith("codex:abcd1234")
    detailProps.onRetry(true)
    expect(props.onRetryPlugin).toHaveBeenCalledWith("codex:abcd1234", true)
  })

  it("passes accounts and account actions to SettingsPage", () => {
    const onAddAccount = vi.fn()
    const onUpdateAccount = vi.fn()
    const onRemoveAccount = vi.fn()
    const onCaptureAccount = vi.fn()
    const onDiscoverAccounts = vi.fn()
    const accounts = [
      {
        id: "codex",
        providerId: "codex",
        kind: "default" as const,
        displayLabel: "Current login",
        enabled: true,
      },
    ]
    const props = {
      ...createProps(),
      accounts,
      onAddAccount,
      onUpdateAccount,
      onRemoveAccount,
      onCaptureAccount,
      onDiscoverAccounts,
    }
    useAppUiStore.getState().setActiveView("settings")
    render(<AppContent {...props} />)

    expect(settingsPageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accounts,
        onAddAccount,
        onUpdateAccount,
        onRemoveAccount,
        onCaptureAccount,
        onDiscoverAccounts,
      })
    )
  })
})
