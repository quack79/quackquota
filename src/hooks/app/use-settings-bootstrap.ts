import { useCallback, useEffect, useRef } from "react"
import { invoke, isTauri } from "@tauri-apps/api/core"
import {
  disable as disableAutostart,
  enable as enableAutostart,
  isEnabled as isAutostartEnabled,
} from "@tauri-apps/plugin-autostart"
import type { CachedUsageSnapshot, PluginMeta, ProviderAccount } from "@/lib/plugin-types"
import {
  arePluginSettingsEqual,
  DEFAULT_AUTO_UPDATE_INTERVAL,
  DEFAULT_DISPLAY_MODE,
  DEFAULT_GLOBAL_SHORTCUT,
  DEFAULT_MENUBAR_ICON_STYLE,
  DEFAULT_MENUBAR_METRIC,
  DEFAULT_RESET_TIMER_DISPLAY_MODE,
  DEFAULT_ROW_DENSITY,
  DEFAULT_START_ON_LOGIN,
  DEFAULT_THEME_MODE,
  DEFAULT_TIME_FORMAT_MODE,
  getEnabledPluginIds,
  loadAutoUpdateInterval,
  loadDisplayMode,
  loadGlobalShortcut,
  loadMenubarIconStyle,
  loadMenubarMetric,
  migrateLegacyTraySettings,
  migrateWindsurfToDevin,
  loadPluginSettings,
  loadResetTimerDisplayMode,
  loadRowDensity,
  loadStartOnLogin,
  loadThemeMode,
  loadTimeFormatMode,
  normalizePluginSettings,
  savePluginSettings,
  type AutoUpdateIntervalMinutes,
  type DisplayMode,
  type GlobalShortcut,
  type MenubarIconStyle,
  type MenubarMetric,
  type PluginSettings,
  type ResetTimerDisplayMode,
  type RowDensity,
  type ThemeMode,
  type TimeFormatMode,
} from "@/lib/settings"

type UseSettingsBootstrapArgs = {
  setPluginSettings: (value: PluginSettings | null) => void
  setPluginsMeta: (value: PluginMeta[]) => void
  setAccounts?: (value: ProviderAccount[]) => void
  setAutoUpdateInterval: (value: AutoUpdateIntervalMinutes) => void
  setThemeMode: (value: ThemeMode) => void
  setDisplayMode: (value: DisplayMode) => void
  setRowDensity: (value: RowDensity) => void
  setResetTimerDisplayMode: (value: ResetTimerDisplayMode) => void
  setTimeFormatMode: (value: TimeFormatMode) => void
  setGlobalShortcut: (value: GlobalShortcut) => void
  setStartOnLogin: (value: boolean) => void
  setMenubarIconStyle: (value: MenubarIconStyle) => void
  setMenubarMetric: (value: MenubarMetric) => void
  setLoadingForPlugins: (ids: string[]) => void
  setErrorForPlugins: (ids: string[], error: string) => void
  startBatch: (pluginIds?: string[]) => Promise<string[] | undefined>
  hydrateFromCache: (snapshots: CachedUsageSnapshot[]) => void
}

export function useSettingsBootstrap({
  setPluginSettings,
  setPluginsMeta,
  setAccounts,
  setAutoUpdateInterval,
  setThemeMode,
  setDisplayMode,
  setRowDensity,
  setResetTimerDisplayMode,
  setTimeFormatMode,
  setGlobalShortcut,
  setStartOnLogin,
  setMenubarIconStyle,
  setMenubarMetric,
  setLoadingForPlugins,
  setErrorForPlugins,
  startBatch,
  hydrateFromCache,
}: UseSettingsBootstrapArgs) {
  const autostartQueueRef = useRef<Promise<void>>(Promise.resolve())

  // Serialize login-item changes: check-then-apply must not overlap, or a
  // quick On -> Off can read stale state and leave the login item behind.
  const applyStartOnLogin = useCallback((value: boolean) => {
    if (!isTauri()) return Promise.resolve()
    const run = async () => {
      const currentlyEnabled = await isAutostartEnabled()
      if (currentlyEnabled === value) return

      if (value) {
        await enableAutostart()
        return
      }

      await disableAutostart()
    }
    const task = autostartQueueRef.current.then(run)
    autostartQueueRef.current = task.catch(() => {})
    return task
  }, [])

  useEffect(() => {
    let isMounted = true

    const loadSettings = async () => {
      try {
        const availablePlugins = await invoke<PluginMeta[]>("list_plugins")
        if (!isMounted) return
        setPluginsMeta(availablePlugins)

        let loadedAccounts: ProviderAccount[] = []
        try {
          const accounts = await invoke<ProviderAccount[]>("list_accounts")
          loadedAccounts = Array.isArray(accounts) ? accounts : []
        } catch (error) {
          console.error("Failed to load accounts:", error)
        }
        if (!isMounted) return
        setAccounts?.(loadedAccounts)

        const storedSettings = await loadPluginSettings()
        const migratedSettings = migrateWindsurfToDevin(storedSettings)
        const normalized = normalizePluginSettings(migratedSettings, availablePlugins)
        if (!arePluginSettingsEqual(storedSettings, normalized)) {
          await savePluginSettings(normalized)
        }

        let storedInterval = DEFAULT_AUTO_UPDATE_INTERVAL
        try {
          storedInterval = await loadAutoUpdateInterval()
        } catch (error) {
          console.error("Failed to load auto-update interval:", error)
        }

        let storedThemeMode = DEFAULT_THEME_MODE
        try {
          storedThemeMode = await loadThemeMode()
        } catch (error) {
          console.error("Failed to load theme mode:", error)
        }

        let storedDisplayMode = DEFAULT_DISPLAY_MODE
        try {
          storedDisplayMode = await loadDisplayMode()
        } catch (error) {
          console.error("Failed to load display mode:", error)
        }

        let storedRowDensity = DEFAULT_ROW_DENSITY
        try {
          storedRowDensity = await loadRowDensity()
        } catch (error) {
          console.error("Failed to load row density:", error)
        }

        let storedResetTimerDisplayMode = DEFAULT_RESET_TIMER_DISPLAY_MODE
        try {
          storedResetTimerDisplayMode = await loadResetTimerDisplayMode()
        } catch (error) {
          console.error("Failed to load reset timer display mode:", error)
        }

        let storedTimeFormatMode = DEFAULT_TIME_FORMAT_MODE
        try {
          storedTimeFormatMode = await loadTimeFormatMode()
        } catch (error) {
          console.error("Failed to load time format mode:", error)
        }

        let storedGlobalShortcut = DEFAULT_GLOBAL_SHORTCUT
        try {
          storedGlobalShortcut = await loadGlobalShortcut()
        } catch (error) {
          console.error("Failed to load global shortcut:", error)
        }

        let storedStartOnLogin = DEFAULT_START_ON_LOGIN
        let startOnLoginLoaded = true
        try {
          storedStartOnLogin = await loadStartOnLogin()
        } catch (error) {
          startOnLoginLoaded = false
          console.error("Failed to load start on login:", error)
        }

        if (startOnLoginLoaded) {
          try {
            await applyStartOnLogin(storedStartOnLogin)
          } catch (error) {
            console.error("Failed to apply start on login setting:", error)
          }
        }
        try {
          await migrateLegacyTraySettings()
        } catch (error) {
          console.error("Failed to migrate legacy tray settings:", error)
        }

        let storedMenubarIconStyle = DEFAULT_MENUBAR_ICON_STYLE
        try {
          storedMenubarIconStyle = await loadMenubarIconStyle()
        } catch (error) {
          console.error("Failed to load menubar icon style:", error)
        }

        let storedMenubarMetric = DEFAULT_MENUBAR_METRIC
        try {
          storedMenubarMetric = await loadMenubarMetric()
        } catch (error) {
          console.error("Failed to load menubar metric:", error)
        }

        if (isMounted) {
          setPluginSettings(normalized)
          setAutoUpdateInterval(storedInterval)
          setThemeMode(storedThemeMode)
          setDisplayMode(storedDisplayMode)
          setRowDensity(storedRowDensity)
          setResetTimerDisplayMode(storedResetTimerDisplayMode)
          setTimeFormatMode(storedTimeFormatMode)
          setGlobalShortcut(storedGlobalShortcut)
          setStartOnLogin(storedStartOnLogin)
          setMenubarIconStyle(storedMenubarIconStyle)
          setMenubarMetric(storedMenubarMetric)

          // Seed cards from the persisted cache before the live refresh so the
          // panel shows the last known-good data instantly, and a transient
          // probe failure never blanks a card that already has data.
          try {
            const cached = await invoke<CachedUsageSnapshot[]>("get_cached_usage")
            if (isMounted) hydrateFromCache(cached)
          } catch (error) {
            console.error("Failed to hydrate usage from cache:", error)
          }

          const enabledIds = getEnabledPluginIds(normalized)
          const enabledProviderIds = new Set(enabledIds)
          const enabledAccountIds = loadedAccounts
            .filter(
              (account) =>
                account.kind !== "default" &&
                account.matchesDefault !== true &&
                account.enabled !== false &&
                enabledProviderIds.has(account.providerId)
            )
            .map((account) => account.id)
          const loadingIds = [...enabledIds, ...enabledAccountIds]
          setLoadingForPlugins(loadingIds)
          try {
            await startBatch(enabledIds)
          } catch (error) {
            console.error("Failed to start probe batch:", error)
            if (isMounted) {
              setErrorForPlugins(enabledIds, "Failed to start probe")
            }
          }
        }
      } catch (e) {
        console.error("Failed to load plugin settings:", e)
      }
    }

    loadSettings()

    return () => {
      isMounted = false
    }
  }, [
    applyStartOnLogin,
    setAutoUpdateInterval,
    setDisplayMode,
    setErrorForPlugins,
    setGlobalShortcut,
    setLoadingForPlugins,
    setMenubarIconStyle,
    setMenubarMetric,
    setRowDensity,
    migrateWindsurfToDevin,
    migrateLegacyTraySettings,
    setAccounts,
    setPluginSettings,
    setPluginsMeta,
    setResetTimerDisplayMode,
    setStartOnLogin,
    setThemeMode,
    setTimeFormatMode,
    startBatch,
  ])

  return {
    applyStartOnLogin,
  }
}
