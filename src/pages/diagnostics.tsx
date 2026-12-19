import { useEffect, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { SettingRow } from "@/components/settings/setting-row"
import { QqButton } from "@/components/qq/qq-button"
import { isWindows } from "@/lib/platform"

const LOG_LEVEL_HINT = isWindows
  ? "Errors only by default. Change it from the tray icon's right-click menu under Debug Level."
  : "Errors only by default. Change it from the menu bar icon's right-click menu under Debug Level."

export function DiagnosticsPage() {
  const [logPath, setLogPath] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [copyStatus, setCopyStatus] = useState("")
  const clipboardAvailable =
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.writeText === "function"

  useEffect(() => {
    let cancelled = false
    async function loadLogPath() {
      try {
        const path = await invoke<string>("get_log_path")
        if (!cancelled) setLogPath(path)
      } catch {
        if (!cancelled) setLoadError(true)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void loadLogPath()
    return () => {
      cancelled = true
    }
  }, [])

  async function copyLogPath() {
    if (!logPath) return
    setCopyStatus("")
    try {
      await navigator.clipboard.writeText(logPath)
      setCopyStatus("Copied log path.")
    } catch {
      setCopyStatus("Could not copy the log path.")
    }
  }

  return (
    <div className="px-3.5 pb-3.5 pt-1.5">
      <SettingRow label="Log level" hint={LOG_LEVEL_HINT}>
        <span className="text-[12px] font-medium text-qq-ink">Error</span>
      </SettingRow>

      <div className="border-b border-qq-line py-[9px] text-[12px]">
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0">
            <b className="font-[640]">Log file</b>
            <small className="mt-0.5 block text-[11px] text-qq-muted">
              Path to the current log file.
            </small>
          </div>
          {logPath && clipboardAvailable && (
            <QqButton variant="secondary" onClick={() => void copyLogPath()}>
              Copy log path
            </QqButton>
          )}
        </div>
        <div className="mt-1.5">
          {loading ? (
            <p role="status" className="text-[12px] text-qq-muted">
              Loading log path…
            </p>
          ) : loadError ? (
            <p className="text-[12px] text-qq-muted">Could not read the log path.</p>
          ) : (
            <code className="block select-text break-all rounded-[6px] bg-qq-surface px-2 py-1.5 font-mono text-[11px] text-qq-ink">
              {logPath}
            </code>
          )}
        </div>
        {copyStatus && (
          <p role="status" className="mt-1 text-[11px] text-qq-muted">
            {copyStatus}
          </p>
        )}
      </div>
    </div>
  )
}
