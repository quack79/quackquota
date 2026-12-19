import { useShallow } from "zustand/react/shallow"
import { OverviewPage } from "@/pages/overview"
import { ProviderDetailPage } from "@/pages/provider-detail"
import { SettingsPage } from "@/pages/settings"
import { AboutPage } from "@/pages/about"
import { ChangelogPage } from "@/pages/changelog"
import { DiagnosticsPage } from "@/pages/diagnostics"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import type { SettingsPluginState } from "@/hooks/app/use-settings-plugin-list"
import type { TraySettingsPreview } from "@/hooks/app/use-tray-icon"
import type { UpdateStatus } from "@/hooks/use-app-update"
import type { AccountUpdatePatch } from "@/components/provider-accounts"
import { getDisplayPluginKey } from "@/lib/accounts"
import type {
  AddAccountInput,
  DiscoveredAccount,
  ProviderAccount,
} from "@/lib/plugin-types"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"
import { useAppUiStore } from "@/stores/app-ui-store"
import type {
  AutoUpdateIntervalMinutes,
  DisplayMode,
  GlobalShortcut,
  MenubarIconStyle,
  MenubarMetric,
  ResetTimerDisplayMode,
  ThemeMode,
  TimeFormatMode,
} from "@/lib/settings"

type AppContentDerivedProps = {
  displayPlugins: DisplayPluginState[]
  settingsPlugins: SettingsPluginState[]
  selectedPlugin: DisplayPluginState | null
  version: string
  updateStatus: UpdateStatus
  onCheckForUpdates: () => void
}

export type AppContentActionProps = {
  accounts?: ProviderAccount[]
  onAddAccount?: (input: AddAccountInput) => Promise<unknown>
  onUpdateAccount?: (id: string, patch: AccountUpdatePatch) => Promise<unknown>
  onRemoveAccount?: (id: string) => Promise<unknown>
  onCaptureAccount?: (providerId: string, label?: string | null) => Promise<unknown>
  onDiscoverAccounts?: (providerId: string) => Promise<DiscoveredAccount[]>
  onRetryPlugin: (id: string, credentialsChanged?: boolean) => void
  onReorder: (orderedIds: string[]) => void
  onToggle: (id: string) => void
  onSetEnabled: (enabledIds: string[]) => void
  onOpenSettings: () => void
  onAutoUpdateIntervalChange: (value: AutoUpdateIntervalMinutes) => void
  onThemeModeChange: (mode: ThemeMode) => void
  onDisplayModeChange: (mode: DisplayMode) => void
  onResetTimerDisplayModeChange: (mode: ResetTimerDisplayMode) => void
  onResetTimerDisplayModeToggle: () => void
  onTimeFormatModeChange: (mode: TimeFormatMode) => void
  onMenubarIconStyleChange: (value: MenubarIconStyle) => void
  onMenubarMetricChange: (value: MenubarMetric) => void
  traySettingsPreview: TraySettingsPreview
  onGlobalShortcutChange: (value: GlobalShortcut) => void
  startOnLoginError?: string | null
  onStartOnLoginChange: (value: boolean) => void
}

export type AppContentProps = AppContentDerivedProps & AppContentActionProps

export function AppContent({
  displayPlugins,
  settingsPlugins,
  selectedPlugin,
  version,
  updateStatus,
  onCheckForUpdates,
  accounts,
  onAddAccount,
  onUpdateAccount,
  onRemoveAccount,
  onCaptureAccount,
  onDiscoverAccounts,
  onRetryPlugin,
  onReorder,
  onToggle,
  onSetEnabled,
  onOpenSettings,
  onAutoUpdateIntervalChange,
  onThemeModeChange,
  onDisplayModeChange,
  onResetTimerDisplayModeChange,
  onResetTimerDisplayModeToggle,
  onTimeFormatModeChange,
  onMenubarIconStyleChange,
  onMenubarMetricChange,
  traySettingsPreview,
  onGlobalShortcutChange,
  startOnLoginError,
  onStartOnLoginChange,
}: AppContentProps) {
  const { activeView, setActiveView } = useAppUiStore(
    useShallow((state) => ({
      activeView: state.activeView,
      setActiveView: state.setActiveView,
    }))
  )

  const {
    displayMode,
    resetTimerDisplayMode,
    timeFormatMode,
    menubarIconStyle,
    menubarMetric,
    autoUpdateInterval,
    globalShortcut,
    themeMode,
    startOnLogin,
  } = useAppPreferencesStore(
    useShallow((state) => ({
      displayMode: state.displayMode,
      resetTimerDisplayMode: state.resetTimerDisplayMode,
      timeFormatMode: state.timeFormatMode,
      menubarIconStyle: state.menubarIconStyle,
      menubarMetric: state.menubarMetric,
      autoUpdateInterval: state.autoUpdateInterval,
      globalShortcut: state.globalShortcut,
      themeMode: state.themeMode,
      startOnLogin: state.startOnLogin,
    }))
  )

  if (activeView === "home") {
    return (
      <OverviewPage
        plugins={displayPlugins}
        allPlugins={settingsPlugins}
        onSetEnabled={onSetEnabled}
        onRetryPlugin={onRetryPlugin}
        onSelectProvider={setActiveView}
        onOpenSettings={onOpenSettings}
        displayMode={displayMode}
        resetTimerDisplayMode={resetTimerDisplayMode}
        timeFormatMode={timeFormatMode}
      />
    )
  }

  if (activeView === "settings") {
    return (
      <SettingsPage
        plugins={settingsPlugins}
        accounts={accounts}
        onAddAccount={onAddAccount}
        onUpdateAccount={onUpdateAccount}
        onRemoveAccount={onRemoveAccount}
        onCaptureAccount={onCaptureAccount}
        onDiscoverAccounts={onDiscoverAccounts}
        onReorder={onReorder}
        onToggle={onToggle}
        autoUpdateInterval={autoUpdateInterval}
        onAutoUpdateIntervalChange={onAutoUpdateIntervalChange}
        themeMode={themeMode}
        onThemeModeChange={onThemeModeChange}
        displayMode={displayMode}
        onDisplayModeChange={onDisplayModeChange}
        resetTimerDisplayMode={resetTimerDisplayMode}
        onResetTimerDisplayModeChange={onResetTimerDisplayModeChange}
        timeFormatMode={timeFormatMode}
        onTimeFormatModeChange={onTimeFormatModeChange}
        menubarIconStyle={menubarIconStyle}
        onMenubarIconStyleChange={onMenubarIconStyleChange}
        menubarMetric={menubarMetric}
        onMenubarMetricChange={onMenubarMetricChange}
        traySettingsPreview={traySettingsPreview}
        globalShortcut={globalShortcut}
        onGlobalShortcutChange={onGlobalShortcutChange}
        startOnLogin={startOnLogin}
        startOnLoginError={startOnLoginError}
        onStartOnLoginChange={onStartOnLoginChange}
        onShowAbout={() => setActiveView("about")}
        onOpenDiagnostics={() => setActiveView("diagnostics")}
      />
    )
  }

  if (activeView === "about") {
    return (
      <AboutPage
        version={version}
        updateStatus={updateStatus}
        onCheckForUpdates={onCheckForUpdates}
        onShowChangelog={() => setActiveView("changelog")}
      />
    )
  }

  if (activeView === "changelog") {
    return (
      <ChangelogPage
        version={version}
        onShowAbout={() => setActiveView("about")}
      />
    )
  }

  if (activeView === "diagnostics") {
    return <DiagnosticsPage />
  }

  const handleRetry = selectedPlugin
    ? (credentialsChanged?: boolean) => {
        const accountKey = getDisplayPluginKey(selectedPlugin)
        if (credentialsChanged === true) onRetryPlugin(accountKey, true)
        else onRetryPlugin(accountKey)
      }
    : /* v8 ignore next */ undefined

  const siblingAccounts = selectedPlugin
    ? displayPlugins.filter(
        (plugin) => plugin.meta.id === selectedPlugin.meta.id
      )
    : []

  return (
    <ProviderDetailPage
      plugin={selectedPlugin}
      accounts={siblingAccounts}
      onSelectAccount={(accountKey) => setActiveView(accountKey)}
      onRetry={handleRetry}
      displayMode={displayMode}
      resetTimerDisplayMode={resetTimerDisplayMode}
      timeFormatMode={timeFormatMode}
      onResetTimerDisplayModeToggle={onResetTimerDisplayModeToggle}
      onBack={() => setActiveView("home")}
    />
  )
}
