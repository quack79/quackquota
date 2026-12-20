import type { ReactNode } from "react"
import { formatBalance, refreshGbpRate, useGbpRate, type GbpQuote } from "@/lib/gbp-rate"
import type { BalanceCurrency } from "@/lib/settings"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"

export function useBalanceConversion() {
  const currency = useAppPreferencesStore((state) => state.balanceCurrency)
  const { quote, loading, failed } = useGbpRate(currency === "GBP")
  const isGbp = currency === "GBP"
  return {
    currency,
    quote: isGbp ? quote : null,
    loading: isGbp ? loading : false,
    failed: isGbp ? failed : false,
  }
}

export function BalanceConversionDetails({
  amountUsd,
  currency,
  quote,
  loading,
  failed,
  textClassName = "text-xs text-muted-foreground",
  buttonClassName = "text-xs underline text-muted-foreground",
  children,
}: {
  amountUsd: number
  currency: BalanceCurrency
  quote: GbpQuote | null
  loading: boolean
  failed: boolean
  textClassName?: string
  buttonClassName?: string
  children?: ReactNode
}) {
  const conversion = currency === "GBP" ? quote : null
  return (
    <>
      {conversion && (
        <p className={textClassName}>
          {formatBalance(amountUsd, null)} USD · ECB rate {conversion.date}{failed ? " (cached)" : ""}
        </p>
      )}
      {children}
      {currency === "GBP" && !conversion && (
        <p className={textClassName} role="status">
          {loading ? "Loading GBP rate; showing USD." : "GBP conversion unavailable; showing USD."}
        </p>
      )}
      {currency === "GBP" && failed && (
        <button
          type="button"
          className={buttonClassName}
          disabled={loading}
          onClick={() => void refreshGbpRate(true)}
        >
          Retry GBP rate
        </button>
      )}
    </>
  )
}

export function BalanceAmount({ label, amountUsd, subtitle, color }: {
  label: string; amountUsd: number; subtitle?: string; color?: string
}) {
  const { currency, quote, loading, failed } = useBalanceConversion()
  const primary = ["Account balance", "Available balance", "Key remaining"].includes(label)

  return (
    <div className={primary ? "py-1 space-y-1" : "space-y-0.5"}>
      <div className="flex flex-wrap justify-between items-baseline gap-x-3 gap-y-1">
        <span className="text-sm text-foreground">{label}</span>
        <span className={primary ? "text-2xl font-semibold tabular-nums text-foreground" : "text-base font-medium tabular-nums text-foreground"}
          style={color ? { color } : undefined}>
          {formatBalance(amountUsd, quote)}
        </span>
      </div>
      <BalanceConversionDetails
        amountUsd={amountUsd}
        currency={currency}
        quote={quote}
        loading={loading}
        failed={failed}
      >
        {subtitle && <p className="text-xs leading-relaxed text-muted-foreground">{subtitle}</p>}
      </BalanceConversionDetails>
    </div>
  )
}
