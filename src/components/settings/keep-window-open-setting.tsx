import { useState } from "react"
import { SettingRow } from "@/components/settings/setting-row"
import { QqButton } from "@/components/qq/qq-button"
import { saveKeepWindowOpen } from "@/lib/settings"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"

export function KeepWindowOpenSetting() {
  const keepOpen = useAppPreferencesStore((state) => state.keepWindowOpen)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  async function toggle() {
    const next = !keepOpen
    setSaving(true)
    setError(false)
    try {
      await saveKeepWindowOpen(next)
      useAppPreferencesStore.getState().setKeepWindowOpen(next)
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <SettingRow
        label="Keep window open"
        hint="Keep the panel visible when switching apps."
      >
        <QqButton
          variant="secondary"
          aria-label="Keep window open"
          aria-pressed={keepOpen}
          disabled={saving}
          onClick={() => void toggle()}
        >
          {keepOpen ? "On" : "Off"}
        </QqButton>
      </SettingRow>
      {error && (
        <p role="alert" className="py-1 text-[11px] text-qq-critical">
          Could not save keep-open setting.
        </p>
      )}
    </>
  )
}
