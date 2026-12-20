import { useEffect, useRef } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { PhysicalPosition } from "@tauri-apps/api/dpi"
import { useShallow } from "zustand/react/shallow"
import { AppContent, type AppContentActionProps } from "@/components/app/app-content"
import {
  beginPanelDrag,
  isPanelDragStart,
  type PanelDragSession,
} from "@/components/app/panel-drag"
import { LegacyInstallNotice } from "@/components/legacy-install-notice"
import { PanelFooter } from "@/components/panel-footer"
import { SideNav, type NavPlugin, type PluginContextAction } from "@/components/side-nav"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import type { SettingsPluginState } from "@/hooks/app/use-settings-plugin-list"
import { useAppVersion } from "@/hooks/app/use-app-version"
import { usePanel } from "@/hooks/app/use-panel"
import { useAppUpdate } from "@/hooks/use-app-update"
import { WindowControls } from "@/components/window-controls"
import { useBalanceWindowPreferences } from "@/hooks/app/use-balance-window-preferences"
import { useAppUiStore } from "@/stores/app-ui-store"

const ARROW_OVERHEAD_PX = 37

type AppShellProps = {
  onRefreshAll: () => void
  navPlugins: NavPlugin[]
  displayPlugins: DisplayPluginState[]
  settingsPlugins: SettingsPluginState[]
  autoUpdateNextAt: number | null
  selectedPlugin: DisplayPluginState | null
  onPluginContextAction: (pluginId: string, action: PluginContextAction) => void
  isPluginRefreshAvailable: (pluginId: string) => boolean
  onNavReorder: (orderedIds: string[]) => void
  appContentProps: AppContentActionProps
}

export function AppShell({
  onRefreshAll,
  navPlugins,
  displayPlugins,
  settingsPlugins,
  autoUpdateNextAt,
  selectedPlugin,
  onPluginContextAction,
  isPluginRefreshAvailable,
  onNavReorder,
  appContentProps,
}: AppShellProps) {
  useBalanceWindowPreferences()
  const {
    activeView,
    setActiveView,
    showAbout,
    setShowAbout,
  } = useAppUiStore(
    useShallow((state) => ({
      activeView: state.activeView,
      setActiveView: state.setActiveView,
      showAbout: state.showAbout,
      setShowAbout: state.setShowAbout,
    }))
  )

  const {
    containerRef,
    scrollRef,
    canScrollDown,
    maxPanelHeightPx,
  } = usePanel({
    activeView,
    setActiveView,
    showAbout,
    setShowAbout,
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

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="flex flex-col items-center p-6 pt-1.5 bg-transparent outline-none"
    >
      <div className="tray-arrow" />
      <div
        className="relative bg-card rounded-xl overflow-hidden select-none w-full border shadow-lg flex flex-col"
        style={maxPanelHeightPx ? { maxHeight: `${maxPanelHeightPx - ARROW_OVERHEAD_PX}px` } : undefined}
      >
        {isWindows && (
          <div
            onMouseDown={handlePanelDragStart}
            className="flex h-8 w-full shrink-0 items-center gap-2 px-2"
          >
            <div
              aria-hidden="true"
              title="Drag to move · double-click to snap back to the tray"
              onDoubleClick={handlePanelDragReset}
              className="flex flex-1 h-full cursor-grab items-center justify-center active:cursor-grabbing"
            >
              <div className="pointer-events-none h-1 w-8 rounded-full bg-border" />
            </div>
            <WindowControls />
          </div>
        )}
        <div className="flex flex-1 min-h-0 flex-row">
          <SideNav
            activeView={activeView}
            onViewChange={setActiveView}
            plugins={navPlugins}
            onPluginContextAction={onPluginContextAction}
            isPluginRefreshAvailable={isPluginRefreshAvailable}
            onReorder={onNavReorder}
          />
          <div className="flex-1 flex flex-col px-3 pt-2 pb-1.5 min-w-0 bg-card dark:bg-muted/50">
            <div className="relative flex-1 min-h-0">
              <div ref={scrollRef} className="h-full overflow-y-auto scrollbar-none">
                <AppContent
                  {...appContentProps}
                  displayPlugins={displayPlugins}
                  settingsPlugins={settingsPlugins}
                  selectedPlugin={selectedPlugin}
                />
              </div>
              <div
                className={`pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-card dark:from-muted/50 to-transparent transition-opacity duration-200 ${canScrollDown ? "opacity-100" : "opacity-0"}`}
              />
            </div>
            <LegacyInstallNotice />
            <PanelFooter
              version={appVersion}
              autoUpdateNextAt={autoUpdateNextAt}
              updateStatus={updateStatus}
              onUpdateInstall={triggerInstall}
              onUpdateCheck={checkForUpdates}
              onRefreshAll={onRefreshAll}
              showAbout={showAbout}
              onShowAbout={() => setShowAbout(true)}
              onCloseAbout={() => setShowAbout(false)}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
