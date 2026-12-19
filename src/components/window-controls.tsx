import { useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { Minus, Pin } from "lucide-react"
import { isWindows } from "@/lib/platform"
import { saveKeepWindowOpen } from "@/lib/settings"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"
import { cn } from "@/lib/utils"

const headerIconClass =
  "inline-grid h-8 w-8 place-items-center rounded-[7px] p-0 text-qq-header-ink transition-colors hover:bg-[#e5ffed24] disabled:cursor-default disabled:opacity-55 aria-pressed:bg-[#e5ffed24]"

const MINIMISE_TARGET = isWindows ? "tray" : "menu bar"

export function WindowControls() {
  const keepOpen = useAppPreferencesStore((state) => state.keepWindowOpen)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  async function togglePin() {
    setSaving(true)
    setError("")
    try {
      await saveKeepWindowOpen(!keepOpen)
      useAppPreferencesStore.getState().setKeepWindowOpen(!keepOpen)
    } catch {
      setError("Could not save keep-open setting.")
    } finally {
      setSaving(false)
    }
  }
  async function minimise() {
    setError("")
    try {
      await invoke("hide_panel")
    } catch {
      setError(`Could not minimise to ${MINIMISE_TARGET}. Try again.`)
    }
  }
  return (
    <div
      className="flex items-center gap-1"
      onMouseDown={(event) => event.stopPropagation()}
    >
      {error && (
        <span role="alert" className="text-[11px] text-qq-header-ink">
          {error}
        </span>
      )}
      <button
        type="button"
        className={cn(headerIconClass)}
        aria-label="Keep window open"
        aria-pressed={keepOpen}
        disabled={saving}
        title={
          keepOpen
            ? "Keep window open is on — click to unpin"
            : "Keep window open when switching apps"
        }
        onClick={() => void togglePin()}
      >
        <Pin className="h-4 w-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        className={cn(headerIconClass)}
        aria-label={`Minimise to ${MINIMISE_TARGET}`}
        title={`Minimise to ${MINIMISE_TARGET}`}
        onClick={() => void minimise()}
      >
        <Minus className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  )
}
