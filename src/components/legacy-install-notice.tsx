import { useEffect, useRef, useState } from "react"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { openUrl } from "@tauri-apps/plugin-opener"
import { QqButton } from "@/components/qq/qq-button"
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
      className="mx-[11px] mb-1.5 flex w-[calc(100%-22px)] flex-col gap-2 rounded-lg bg-qq-surface px-[10px] py-[9px] text-[12px] text-qq-ink"
    >
      <p className="min-w-0">
        QuotaQuack is still installed. QuackQuota has replaced it and copied your settings, so you can remove the old app.
      </p>
      <div className="flex flex-wrap items-center justify-end gap-1">
        <QqButton
          variant="primary"
          className="min-h-7 px-2 text-[12px]"
          onClick={handleOpenInstalledApps}
        >
          Open Installed apps
        </QqButton>
        <QqButton
          variant="dim"
          className="min-h-7 px-2 text-[12px]"
          onClick={handleDismiss}
        >
          Dismiss
        </QqButton>
      </div>
    </div>
  )
}
