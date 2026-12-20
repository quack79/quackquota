import { useId, useState } from "react"
import { SettingRow } from "@/components/settings/setting-row"
import { QqSelect } from "@/components/qq/qq-controls"
import {
  ROW_DENSITY_OPTIONS,
  saveRowDensity,
  type RowDensity,
} from "@/lib/settings"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"

export function RowDensitySetting() {
  const id = useId()
  const rowDensity = useAppPreferencesStore((state) => state.rowDensity)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  async function change(next: RowDensity) {
    const previous = useAppPreferencesStore.getState().rowDensity
    if (next === previous) return
    setSaving(true)
    setError(false)
    useAppPreferencesStore.getState().setRowDensity(next)
    try {
      await saveRowDensity(next)
    } catch {
      useAppPreferencesStore.getState().setRowDensity(previous)
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <SettingRow
        label="Row density"
        hint="Compact rows remove the tiny bars."
        htmlFor={id}
      >
        <QqSelect
          id={id}
          value={rowDensity}
          disabled={saving}
          aria-describedby={`${id}-hint`}
          onChange={(event) => void change(event.target.value as RowDensity)}
        >
          {ROW_DENSITY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </QqSelect>
      </SettingRow>
      {error && (
        <p role="alert" className="py-1 text-[11px] text-qq-critical">
          Could not save row density.
        </p>
      )}
    </>
  )
}
