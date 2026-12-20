import { useEffect, useRef, useState } from "react"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { openUrl } from "@tauri-apps/plugin-opener"
import { Button } from "@/components/ui/button"
import {
  loadLegacyQuotaQuackNoticeDismissed,
  saveLegacyQuotaQuackNoticeDismissed,
} from "@/lib/settings"

type LegacyInstallStatus = {
  installed: boolean
  displayVersion?: string
}

export function LegacyInstallNotice() {
  const [visible, setVisible] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false

    const checkLegacyInstall = async () => {
      if (!isTauri()) return
      try {
        const status = await invoke<LegacyInstallStatus | null>(
          "get_legacy_quotaquack_install"
        )
        if (cancelled || status?.installed !== true) return

        const dismissed = await loadLegacyQuotaQuackNoticeDismissed()
        if (cancelled || dismissed) return

        if (mountedRef.current) setVisible(true)
      } catch (error) {
        console.error("Failed to check for legacy QuotaQuack install:", error)
      }
    }

    void checkLegacyInstall()
    return () => {
      cancelled = true
      mountedRef.current = false
    }
  }, [])

  const handleOpenInstalledApps = async () => {
    try {
      await openUrl("ms-settings:appsfeatures")
    } catch (error) {
      console.error("Failed to open installed apps:", error)
    }
  }

  const handleDismiss = async () => {
    try {
      await saveLegacyQuotaQuackNoticeDismissed()
      if (mountedRef.current) setVisible(false)
    } catch (error) {
      console.error("Failed to dismiss legacy QuotaQuack notice:", error)
    }
  }

  if (!visible) return null

  return (
    <div
      role="status"
      className="mt-2 flex w-full flex-col gap-2 rounded-lg border border-border bg-popover px-3 py-2 text-sm text-popover-foreground"
    >
      <p className="min-w-0">
        QuotaQuack is still installed. QuackQuota has replaced it and copied your settings, so you can remove the old app.
      </p>
      <div className="flex flex-wrap items-center justify-end gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleOpenInstalledApps}
        >
          Open Installed apps
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={handleDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  )
}
