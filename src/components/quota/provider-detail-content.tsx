import { useId, useRef, useState } from "react"
import { openUrl } from "@tauri-apps/plugin-opener"
import { ExternalLink } from "lucide-react"
import { BalanceConversionDetails, useBalanceConversion } from "@/components/balance-amount"
import { ProviderApiKey } from "@/components/provider-api-key"
import { ProviderErrorNote } from "@/components/provider-error-note"
import { QqButton } from "@/components/qq/qq-button"
import { LocalTokenChart } from "@/components/quota/local-token-chart"
import { WindowDetailSection } from "@/components/quota/window-detail"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import {
  getDisplayPluginKey,
  getRowAccountLabel,
  isFixtureAccount,
} from "@/lib/accounts"
import { formatBalance, type GbpQuote } from "@/lib/gbp-rate"
import { isMac, isWindows } from "@/lib/platform"
import type { MetricLine } from "@/lib/plugin-types"
import {
  formatAllowanceValue,
  formatClockTime,
  formatResetLabel,
  getBarChartLines,
  getDetailLines,
  getOverviewTextLine,
  getPrimaryProgressLine,
  getSwitchLoginBadge,
  getWeeklyProgressLine,
  getWindowDetail,
  isSwitchLoginBadge,
  type ProgressLine,
} from "@/lib/quota-view"
import type {
  DisplayMode,
  ResetTimerDisplayMode,
  TimeFormatMode,
} from "@/lib/settings"
import { cn } from "@/lib/utils"

const API_KEY_PROVIDER_IDS: Record<string, true> = {
  openrouter: true,
  cheaperinference: true,
}

export type ProviderDetailContentProps = {
  plugin: DisplayPluginState
  accounts?: DisplayPluginState[]
  onSelectAccount?: (accountKey: string) => void
  now: number
  onRetry?: (credentialsChanged?: boolean) => void
  onBack?: () => void
  displayMode: DisplayMode
  resetTimerDisplayMode: ResetTimerDisplayMode
  timeFormatMode: TimeFormatMode
  onResetTimerDisplayModeToggle?: () => void
  refreshCooldownRemainingMs?: number
}

function detailValueText({
  line,
  displayMode,
  resetTimerDisplayMode,
  timeFormatMode,
  now,
  gbpQuote,
}: {
  line: MetricLine
  displayMode: DisplayMode
  resetTimerDisplayMode: ResetTimerDisplayMode
  timeFormatMode: TimeFormatMode
  now: number
  gbpQuote: GbpQuote | null
}): string {
  switch (line.type) {
    case "text":
      return typeof line.amountUsd === "number"
        ? formatBalance(line.amountUsd, gbpQuote)
        : line.value
    case "badge":
      return line.text
    case "progress": {
      const allowance = formatAllowanceValue(line.used, line.limit, line.format, displayMode)
      const reset = formatResetLabel(line.resetsAt, {
        now,
        resetTimerDisplayMode,
        timeFormatMode,
      })
      return reset ? `${allowance} · ${reset}` : allowance
    }
    case "barChart":
      return ""
  }
}

function topLineText(
  line: MetricLine,
  gbpQuote: GbpQuote | null
): string | null {
  if (line.type === "text") {
    return typeof line.amountUsd === "number"
      ? formatBalance(line.amountUsd, gbpQuote)
      : line.value
  }
  if (line.type === "badge") return line.text
  return null
}

export function ProviderDetailContent(props: ProviderDetailContentProps) {
  // Route state (API key disclosure, pending focus) belongs to one provider;
  // remount when the active provider or account changes so nothing carries across.
  return (
    <ProviderDetailContentForProvider
      key={getDisplayPluginKey(props.plugin)}
      {...props}
    />
  )
}

function ProviderDetailContentForProvider({
  plugin,
  accounts,
  onSelectAccount,
  now,
  onRetry,
  onBack,
  displayMode,
  resetTimerDisplayMode,
  timeFormatMode,
  onResetTimerDisplayModeToggle,
  refreshCooldownRemainingMs = 0,
}: ProviderDetailContentProps) {
  const {
    currency,
    quote: gbpQuote,
    loading: gbpLoading,
    failed: gbpFailed,
  } = useBalanceConversion()
  const [apiKeyOpen, setApiKeyOpen] = useState(false)
  const [apiKeyFocusRequest, setApiKeyFocusRequest] = useState(0)
  const tabBaseId = useId()
  const tabRefs = useRef(new Map<string, HTMLButtonElement | null>())
  const tabAccounts = accounts && accounts.length > 1 ? accounts : []
  const hasTabs = tabAccounts.length > 1
  const activeAccountKey = getDisplayPluginKey(plugin)
  const activeTabIndex = Math.max(
    0,
    tabAccounts.findIndex(
      (account) => getDisplayPluginKey(account) === activeAccountKey
    )
  )
  const activeTabId = hasTabs ? `${tabBaseId}-tab-${activeTabIndex}` : undefined
  const tabPanelId = hasTabs ? `${tabBaseId}-panel` : undefined

  const handleTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (tabAccounts.length === 0) return
    let targetIndex: number
    switch (event.key) {
      case "ArrowLeft":
        targetIndex = (index - 1 + tabAccounts.length) % tabAccounts.length
        break
      case "ArrowRight":
        targetIndex = (index + 1) % tabAccounts.length
        break
      case "Home":
        targetIndex = 0
        break
      case "End":
        targetIndex = tabAccounts.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    const targetKey = getDisplayPluginKey(tabAccounts[targetIndex]!)
    onSelectAccount?.(targetKey)
    tabRefs.current.get(targetKey)?.focus()
  }

  const primary = getPrimaryProgressLine(plugin)
  const weekly = getWeeklyProgressLine(plugin)
  const progressLines: ProgressLine[] = []
  if (primary) progressLines.push(primary.line)
  if (weekly && weekly.label !== primary?.line.label) {
    progressLines.push(weekly)
  }

  const windowDetails = progressLines.map((line) =>
    getWindowDetail(line, {
      displayMode,
      resetTimerDisplayMode,
      timeFormatMode,
      now,
      currency,
      gbpQuote,
    })
  )

  const switchBadge = getSwitchLoginBadge(plugin)
  const topLine =
    switchBadge ??
    (progressLines.length === 0 ? getOverviewTextLine(plugin) : null)
  const topIsSwitch = isSwitchLoginBadge(topLine)
  const topText =
    topLine != null ? topLineText(topLine, gbpQuote) : null
  const topLineAmountUsd =
    topLine?.type === "text" && typeof topLine.amountUsd === "number"
      ? topLine.amountUsd
      : null

  const chartLines = getBarChartLines(plugin).filter((line) => line.points.length > 0)
  const excludedLabels = [
    ...progressLines.map((line) => line.label),
    ...(topLine ? [topLine.label] : []),
  ]
  const moreLines = getDetailLines(plugin, excludedLabels).filter(
    (line) => line.type !== "barChart"
  )

  const links = (plugin.meta.links ?? [])
    .map((link) => ({ label: link.label.trim(), url: link.url.trim() }))
    .filter(
      (link) =>
        link.label.length > 0 &&
        link.url.length > 0 &&
        (link.url.startsWith("https://") || link.url.startsWith("http://"))
    )

  const isApiKeyProvider = API_KEY_PROVIDER_IDS[plugin.meta.id] === true
  const hasAnyData = plugin.data != null

  const openApiKey = () => {
    setApiKeyOpen(true)
    setApiKeyFocusRequest((request) => request + 1)
  }

  return (
    <div className="grid gap-3 px-4 py-3">
      {hasTabs ? (
        <div
          role="tablist"
          aria-label={`${plugin.meta.name} accounts`}
          className="flex flex-wrap gap-1 rounded-[8px] bg-qq-surface p-1"
        >
          {tabAccounts.map((account, index) => {
            const key = getDisplayPluginKey(account)
            const active = index === activeTabIndex
            const label = getRowAccountLabel(account)
            return (
              <button
                key={key}
                ref={(node) => {
                  if (node) tabRefs.current.set(key, node)
                  else tabRefs.current.delete(key)
                }}
                id={`${tabBaseId}-tab-${index}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={tabPanelId}
                tabIndex={active ? 0 : -1}
                title={label}
                onClick={() => onSelectAccount?.(key)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
                className={cn(
                  "inline-flex min-h-7 min-w-0 flex-1 items-center justify-center gap-1 truncate rounded-[6px] px-2 py-1 text-[12px] font-[640] transition-colors",
                  active
                    ? "bg-qq-base text-qq-ink shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
                    : "text-qq-muted hover:bg-qq-lift hover:text-qq-ink"
                )}
              >
                <span className="truncate">{label}</span>
                {isFixtureAccount(account) ? (
                  <span className="shrink-0 rounded-[4px] bg-qq-surface px-1 py-0.5 text-[9px] font-[650] text-qq-muted">
                    Test
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}
      <div
        role={hasTabs ? "tabpanel" : undefined}
        id={tabPanelId}
        aria-labelledby={activeTabId}
        tabIndex={hasTabs ? 0 : undefined}
        className="grid gap-3 outline-none"
      >
      <div>
        <ProviderErrorNote
          plugin={plugin}
          now={now}
          timeFormatMode={timeFormatMode}
          onRetry={onRetry}
          onOpenApiKey={openApiKey}
          refreshCooldownRemainingMs={refreshCooldownRemainingMs}
        />
        {windowDetails.map((detail) => (
          <WindowDetailSection
            key={detail.label}
            detail={detail}
            providerName={plugin.meta.name}
            timeFormatMode={timeFormatMode}
            onResetTimerDisplayModeToggle={onResetTimerDisplayModeToggle}
          />
        ))}
        {topLine && topText !== null ? (
          <section
            aria-label={topLine.label}
            className={cn(
              "border-b border-qq-line pb-3 pt-0.5 last:border-b-0",
              topIsSwitch ? "qq-tone-muted" : "qq-tone-normal"
            )}
          >
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-[15px] font-[670]">{topLine.label}</h3>
              <strong className="text-[22px] font-bold leading-[1.24] tracking-[-0.028em] text-[var(--qq-tone)]">
                {topText}
              </strong>
            </div>
            {plugin.lastUpdatedAt != null ? (
              <p className="mt-1 text-[11px] text-qq-muted">
                Checked {formatClockTime(plugin.lastUpdatedAt, timeFormatMode)}
              </p>
            ) : null}
            {topLineAmountUsd !== null ? (
              <BalanceConversionDetails
                amountUsd={topLineAmountUsd}
                currency={currency}
                quote={gbpQuote}
                loading={gbpLoading}
                failed={gbpFailed}
                textClassName="mt-1 text-[11px] text-qq-muted"
                buttonClassName="mt-1 inline-block text-[11px] underline text-qq-muted"
              />
            ) : null}
          </section>
        ) : null}
        {progressLines.length === 0 && !topLine ? (
          plugin.loading && !hasAnyData ? (
            <p role="status" className="text-[12px] text-qq-muted">
              Loading usage…
            </p>
          ) : !hasAnyData && !plugin.error ? (
            <p className="text-[12px] text-qq-muted">
              No reading yet. Check the provider&apos;s connection and refresh.
            </p>
          ) : null
        ) : null}
      </div>

      {chartLines.map((line, index) => (
        <LocalTokenChart key={`${line.label}-${index}`} points={line.points} now={now} />
      ))}

      {moreLines.length > 0 ? (
        <details className="border-t border-qq-line">
          <summary className="cursor-pointer py-[9px] font-[640]">
            More from {plugin.meta.name}
          </summary>
          <dl className="grid grid-cols-[1fr_auto] items-baseline gap-x-2.5 gap-y-[5px] text-[12px]">
            {moreLines.map((line, index) => (
              <div key={`${line.label}-${index}`} className="contents">
                <dt className="text-qq-muted">{line.label}</dt>
                <dd className="text-right">
                  {line.type === "text" && typeof line.amountUsd === "number" ? (
                    <div className="space-y-0.5">
                      <span>{formatBalance(line.amountUsd, gbpQuote)}</span>
                      <BalanceConversionDetails
                        amountUsd={line.amountUsd}
                        currency={currency}
                        quote={gbpQuote}
                        loading={gbpLoading}
                        failed={gbpFailed}
                        textClassName="text-[11px] text-qq-muted"
                        buttonClassName="text-[11px] underline text-qq-muted"
                      />
                    </div>
                  ) : detailValueText({
                    line,
                    displayMode,
                    resetTimerDisplayMode,
                    timeFormatMode,
                    now,
                    gbpQuote,
                  })}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}

      {isApiKeyProvider ? (
        <details
          className="border-t border-qq-line"
          open={apiKeyOpen}
          onToggle={(event) => setApiKeyOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer py-[9px] font-[640]">API key</summary>
          <p className="text-[12px] text-qq-muted">
            {isMac
              ? "API keys are saved in the macOS Keychain."
              : isWindows
                ? "API keys are saved in Windows Credential Manager."
                : "API keys are saved in the system keychain."}
          </p>
          <ProviderApiKey
            key={plugin.meta.id}
            providerId={plugin.meta.id}
            disabled={plugin.loading}
            focusRequest={apiKeyFocusRequest}
            onChanged={() => onRetry?.(true)}
          />
        </details>
      ) : null}

      {onBack ? (
        <div className="flex flex-wrap items-center gap-2">
          <QqButton variant="dim" onClick={onBack}>
            All providers
          </QqButton>
        </div>
      ) : null}

      {links.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {links.map((link) => (
            <button
              key={`${link.label}-${link.url}`}
              type="button"
              onClick={() => {
                openUrl(link.url).catch(console.error)
              }}
              className="inline-flex min-h-7 items-center gap-1 rounded-[6px] px-1.5 text-[12px] font-semibold text-qq-green underline-offset-[3px] hover:bg-qq-lift hover:underline"
            >
              {link.label}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : null}
      </div>
    </div>
  )
}
