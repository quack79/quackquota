import { useEffect, useRef, type ReactNode } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { PhysicalPosition } from "@tauri-apps/api/dpi"
import { RefreshCw } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { AppContent, type AppContentActionProps } from "@/components/app/app-content"
import {
  beginPanelDrag,
  isPanelDragStart,
  type PanelDragSession,
} from "@/components/app/panel-drag"
import { PanelFooter } from "@/components/panel-footer"
import { PanelHeader } from "@/components/qq/panel-header"
import { QqButton } from "@/components/qq/qq-button"
import { QqSelect } from "@/components/qq/qq-controls"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import type { SettingsPluginState } from "@/hooks/app/use-settings-plugin-list"
import { useAppVersion } from "@/hooks/app/use-app-version"
import { usePanel } from "@/hooks/app/use-panel"
import { useAppUpdate } from "@/hooks/use-app-update"
import { useBalanceWindowPreferences } from "@/hooks/app/use-balance-window-preferences"
import { getOverviewMetric, needsAttention, pluginSubtitle } from "@/lib/quota-view"
import type { OverviewSort } from "@/lib/view-types"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"
import { useAppUiStore } from "@/stores/app-ui-store"
import { cn } from "@/lib/utils"

const ARROW_OVERHEAD_PX = 37

const SORT_OPTIONS: { value: OverviewSort; label: string }[] = [
  { value: "manual", label: "Manual order" },
  { value: "attention", label: "Attention first" },
  { value: "weekly", label: "Weekly" },
]

type AppShellProps = {
  onRefreshAll: () => void
  displayPlugins: DisplayPluginState[]
  settingsPlugins: SettingsPluginState[]
  autoUpdateNextAt: number | null
  selectedPlugin: DisplayPluginState | null
  appContentProps: AppContentActionProps
}

export function AppShell({
  onRefreshAll,
  displayPlugins,
  settingsPlugins,
  autoUpdateNextAt,
  selectedPlugin,
  appContentProps,
}: AppShellProps) {
  useBalanceWindowPreferences()
  const {
    activeView,
    setActiveView,
    overviewSort,
    setOverviewSort,
  } = useAppUiStore(
    useShallow((state) => ({
      activeView: state.activeView,
      setActiveView: state.setActiveView,
      overviewSort: state.overviewSort,
      setOverviewSort: state.setOverviewSort,
    }))
  )

  const { displayMode, timeFormatMode } = useAppPreferencesStore(
    useShallow((state) => ({
      displayMode: state.displayMode,
      timeFormatMode: state.timeFormatMode,
    }))
  )

  const { containerRef, maxPanelHeightPx } = usePanel({
    activeView,
    setActiveView,
    displayPlugins,
  })

  const appVersion = useAppVersion()
  const { updateStatus, triggerInstall, checkForUpdates } = useAppUpdate()

  // On Windows the panel is a borderless window with no title bar, so it can get
  // stuck partly off-screen with no way to move it. Give it a drag handle (the top
  // bar). We move the window ourselves with setPosition rather than the OS drag
  // loop (start_dragging): start_dragging briefly drops focus, which the panel's
  // hide-on-blur turns into an instant disappear the moment you grab it.
  // setPosition keeps focus (SWP_NOACTIVATE), so the panel stays put while moving.
  // Gated to Windows — the macOS build is an anchored NSPanel and must not move.
  const isWindows =
    typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent)

  const dragSessionRef = useRef<PanelDragSession | null>(null)
  useEffect(() => () => dragSessionRef.current?.cancel(), [])

  const handlePanelDragStart = (e: React.MouseEvent) => {
    if (!isPanelDragStart(e, isWindows)) return
    e.preventDefault()
    dragSessionRef.current?.cancel()
    dragSessionRef.current = beginPanelDrag(e, {
      appWindow: getCurrentWindow(),
      invoke,
      createPosition: (x, y) => new PhysicalPosition(x, y),
      devicePixelRatio: () => window.devicePixelRatio,
      addWindowListener: (type, handler) => window.addEventListener(type, handler),
      removeWindowListener: (type, handler) => window.removeEventListener(type, handler),
      requestFrame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (handle) => cancelAnimationFrame(handle),
    })
  }

  const handlePanelDragReset = () => {
    const reset = dragSessionRef.current?.reset() ?? invoke("reset_panel_position")
    void reset.catch(() => {})
  }

  const titleRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
  }, [activeView])

  const attentionCount = displayPlugins.filter((plugin) =>
    needsAttention(getOverviewMetric(plugin, { displayMode }).state)
  ).length

  let title = "Usage"
  let subtitle: string | undefined
  let onBack: (() => void) | undefined
  let backLabel: string | undefined
  let actions: ReactNode

  if (activeView === "home") {
    if (displayPlugins.length === 0) {
      title = "Welcome"
    } else {
      title = "Usage"
      subtitle = `${displayPlugins.length} providers · ${
        attentionCount ? `${attentionCount} need attention` : "All checked"
      }`
      actions = (
        <QqSelect
          aria-label="Provider ordering or weekly view"
          value={overviewSort}
          onChange={(event) => setOverviewSort(event.target.value as OverviewSort)}
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </QqSelect>
      )
    }
  } else if (activeView === "settings") {
    title = "Settings"
    onBack = () => setActiveView("home")
    backLabel = "Usage"
  } else if (activeView === "about") {
    title = "About"
    onBack = () => setActiveView("home")
    backLabel = "Usage"
  } else if (activeView === "changelog") {
    title = "Changelog"
    onBack = () => setActiveView("home")
    backLabel = "Usage"
  } else if (activeView === "diagnostics") {
    title = "Diagnostics"
    onBack = () => setActiveView("home")
    backLabel = "Usage"
  } else if (activeView === "connection") {
    title = "Connection"
    onBack = () => setActiveView("home")
    backLabel = "Usage"
  } else {
    title = selectedPlugin?.meta.name ?? "Provider"
    subtitle = selectedPlugin ? pluginSubtitle(selectedPlugin) : undefined
    onBack = () => setActiveView("home")
    backLabel = "Usage"
    if (selectedPlugin) {
      const plugin = selectedPlugin
      actions = (
        <QqButton
          variant="headerIcon"
          aria-label="Refresh provider"
          title="Refresh provider"
          onClick={() => appContentProps.onRetryPlugin(plugin.meta.id)}
        >
          <RefreshCw
            className={cn("h-4 w-4", plugin.loading && "animate-spin")}
            aria-hidden="true"
          />
        </QqButton>
      )
    }
  }

  const dragHandleProps = isWindows
    ? {
        onMouseDown: handlePanelDragStart,
        onDoubleClick: handlePanelDragReset,
        title: "Drag to move · double-click to snap back to the tray",
      }
    : undefined

  const refreshing = displayPlugins.some((plugin) => plugin.loading)
  const hasErrors = displayPlugins.some((plugin) => plugin.error != null)
  const lastCheckedAt = displayPlugins.reduce<number | null>(
    (latest, plugin) =>
      plugin.lastUpdatedAt != null && (latest == null || plugin.lastUpdatedAt > latest)
        ? plugin.lastUpdatedAt
        : latest,
    null
  )

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="flex flex-col items-center px-3 pb-3 pt-1.5 bg-transparent outline-none"
    >
      <div className="tray-arrow" />
      <div
        className="qq qq-window relative flex w-full flex-col overflow-hidden rounded-[14px] border bg-qq-base text-qq-ink select-none"
        style={
          maxPanelHeightPx
            ? { maxHeight: `${maxPanelHeightPx - ARROW_OVERHEAD_PX}px` }
            : undefined
        }
      >
        <PanelHeader
          title={title}
          subtitle={subtitle}
          onBack={onBack}
          backLabel={backLabel}
          onSettings={() => setActiveView("settings")}
          settingsActive={activeView === "settings"}
          actions={actions}
          titleRef={titleRef}
          dragHandleProps={dragHandleProps}
          showWindowControls={isWindows}
        />
        <div className="qq-body qq-scroll min-h-0 flex-1 overflow-auto">
          <AppContent
            {...appContentProps}
            displayPlugins={displayPlugins}
            settingsPlugins={settingsPlugins}
            selectedPlugin={selectedPlugin}
            version={appVersion}
            updateStatus={updateStatus}
            onCheckForUpdates={checkForUpdates}
          />
        </div>
        <PanelFooter
          enabledCount={displayPlugins.length}
          refreshing={refreshing}
          lastCheckedAt={lastCheckedAt}
          hasErrors={hasErrors}
          autoUpdateNextAt={autoUpdateNextAt}
          timeFormatMode={timeFormatMode}
          updateStatus={updateStatus}
          onUpdateInstall={triggerInstall}
          onUpdateCheck={checkForUpdates}
          onRefreshAll={onRefreshAll}
          onShowAbout={() => setActiveView("about")}
        />
      </div>
    </div>
  )
}
