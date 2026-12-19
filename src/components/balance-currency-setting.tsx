import { useId, useState } from "react"
import { SettingRow } from "@/components/settings/setting-row"
import { QqSelect } from "@/components/qq/qq-controls"
import { saveBalanceCurrency, type BalanceCurrency } from "@/lib/settings"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"

const BALANCE_CURRENCIES: BalanceCurrency[] = ["USD", "GBP"]

export function BalanceCurrencySetting() {
  const id = useId()
  const currency = useAppPreferencesStore((state) => state.balanceCurrency)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  async function change(value: BalanceCurrency) {
    if (value === currency) return
    setSaving(true)
    setError(false)
    try {
      await saveBalanceCurrency(value)
      useAppPreferencesStore.getState().setBalanceCurrency(value)
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <SettingRow
        label="Balance currency"
        hint="API balances. GBP values use an estimated conversion."
        htmlFor={id}
      >
        <QqSelect
          id={id}
          value={currency}
          disabled={saving}
          aria-describedby={`${id}-hint`}
          onChange={(event) => void change(event.target.value as BalanceCurrency)}
        >
          {BALANCE_CURRENCIES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </QqSelect>
      </SettingRow>
      {error && (
        <p role="alert" className="py-1 text-[11px] text-qq-critical">
          Could not save balance currency. Try again.
        </p>
      )}
    </>
  )
}
