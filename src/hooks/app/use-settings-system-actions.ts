import { useCallback, useEffect, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import {
  getEnabledPluginIds,
  saveAutoUpdateInterval,
  saveGlobalShortcut,
  saveStartOnLogin,
  type AutoUpdateIntervalMinutes,
  type GlobalShortcut,
  type PluginSettings,
} from "@/lib/settings"

type UseSettingsSystemActionsArgs = {
  pluginSettings: PluginSettings | null
  startOnLogin: boolean
  setAutoUpdateInterval: (value: AutoUpdateIntervalMinutes) => void
  setAutoUpdateNextAt: (value: number | null) => void
  setGlobalShortcut: (value: GlobalShortcut) => void
  setStartOnLogin: (value: boolean) => void
  applyStartOnLogin: (value: boolean) => Promise<void>
}

export function useSettingsSystemActions({
  pluginSettings,
  startOnLogin,
  setAutoUpdateInterval,
  setAutoUpdateNextAt,
  setGlobalShortcut,
  setStartOnLogin,
  applyStartOnLogin,
}: UseSettingsSystemActionsArgs) {
  const [startOnLoginError, setStartOnLoginError] = useState<string | null>(null)
  const startOnLoginQueueRef = useRef<Promise<void>>(Promise.resolve())
  const confirmedStartOnLoginRef = useRef(startOnLogin)
  const pendingStartOnLoginRef = useRef(0)

  useEffect(() => {
    if (pendingStartOnLoginRef.current === 0) {
      confirmedStartOnLoginRef.current = startOnLogin
    }
  }, [startOnLogin])
  const handleAutoUpdateIntervalChange = useCallback((value: AutoUpdateIntervalMinutes) => {
    setAutoUpdateInterval(value)

    if (pluginSettings) {
      const enabledIds = getEnabledPluginIds(pluginSettings)
      if (enabledIds.length > 0) {
        setAutoUpdateNextAt(Date.now() + value * 60_000)
      } else {
        setAutoUpdateNextAt(null)
      }
    }

    void saveAutoUpdateInterval(value).catch((error) => {
      console.error("Failed to save auto-update interval:", error)
    })
  }, [pluginSettings, setAutoUpdateInterval, setAutoUpdateNextAt])

  const handleGlobalShortcutChange = useCallback((value: GlobalShortcut) => {
    setGlobalShortcut(value)
    void saveGlobalShortcut(value).catch((error) => {
      console.error("Failed to save global shortcut:", error)
    })
    invoke("update_global_shortcut", { shortcut: value }).catch((error) => {
      console.error("Failed to update global shortcut:", error)
    })
  }, [setGlobalShortcut])

  const handleStartOnLoginChange = useCallback((value: boolean) => {
    pendingStartOnLoginRef.current += 1
    setStartOnLogin(value)
    const run = async () => {
      setStartOnLoginError(null)
      let saved = false
      try {
        await saveStartOnLogin(value)
        saved = true
        await applyStartOnLogin(value)
        confirmedStartOnLoginRef.current = value
      } catch (error) {
        if (saved) {
          console.error("Failed to update start on login:", error)
        } else {
          console.error("Failed to save start on login:", error)
        }
        const confirmed = confirmedStartOnLoginRef.current
        setStartOnLogin(confirmed)
        if (saved) {
          try {
            await saveStartOnLogin(confirmed)
          } catch (revertError) {
            console.error("Failed to restore start on login:", revertError)
          }
        }
        setStartOnLoginError("Could not update Start at login.")
      } finally {
        pendingStartOnLoginRef.current = Math.max(0, pendingStartOnLoginRef.current - 1)
      }
    }
    // Serialize saving the preference and applying the login item so a quick
    // On -> Off can't interleave and leave a stale LaunchAgent/Run entry.
    const task = startOnLoginQueueRef.current.then(run)
    startOnLoginQueueRef.current = task.catch(() => {})
  }, [applyStartOnLogin, setStartOnLogin])

  return {
    handleAutoUpdateIntervalChange,
    handleGlobalShortcutChange,
    handleStartOnLoginChange,
    startOnLoginError,
  }
}
