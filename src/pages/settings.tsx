import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { BalanceCurrencySetting } from "@/components/balance-currency-setting";
import { KeepWindowOpenSetting } from "@/components/settings/keep-window-open-setting";
import { RowDensitySetting } from "@/components/settings/row-density-setting";
import { SettingRow } from "@/components/settings/setting-row";
import { BrandMark } from "@/components/qq/brand-mark";
import { ProviderBrand } from "@/components/qq/provider-brand";
import { QqButton } from "@/components/qq/qq-button";
import { QqCheckbox, QqInput, QqSelect } from "@/components/qq/qq-controls";
import { GlobalShortcutSection } from "@/components/global-shortcut-section";
import {
  ProviderAccounts,
  type AccountUpdatePatch,
} from "@/components/provider-accounts";
import type {
  AddAccountInput,
  DiscoveredAccount,
  ProviderAccount,
} from "@/lib/plugin-types";
import { getBarFillLayout, getTrayIconSizePx } from "@/lib/tray-bars-icon";
import {
  AUTO_UPDATE_OPTIONS,
  DISPLAY_MODE_OPTIONS,
  MENUBAR_ICON_STYLE_OPTIONS,
  MENUBAR_METRIC_OPTIONS,
  THEME_OPTIONS,
  TIME_FORMAT_OPTIONS,
  type AutoUpdateIntervalMinutes,
  type DisplayMode,
  type GlobalShortcut,
  type MenubarIconStyle,
  type MenubarMetric,
  type ResetTimerDisplayMode,
  type ThemeMode,
  type TimeFormatMode,
} from "@/lib/settings";
import { isMac } from "@/lib/platform";
import type { TraySettingsPreview } from "@/hooks/app/use-tray-icon";
import { cn } from "@/lib/utils";

interface PluginConfig {
  id: string;
  name: string;
  enabled: boolean;
  iconUrl?: string;
  brandColor?: string;
  accountsSupported?: boolean;
}

type SettingsTab = "Display" | "Providers" | "Tray" | "System";

const SETTINGS_TABS: SettingsTab[] = ["Display", "Providers", "Tray", "System"];

const RESET_LABEL_OPTIONS: { value: ResetTimerDisplayMode; label: string }[] = [
  { value: "relative", label: "Countdown" },
  { value: "absolute", label: "Clock time" },
];

const CLOCK_FORMAT_LABELS: Record<TimeFormatMode, string> = {
  auto: "System",
  "12h": "12-hour",
  "24h": "24-hour",
};

const TRAY_METRIC_LABELS: Record<MenubarMetric, string> = {
  default: "Primary",
  weekly: "Weekly",
};

const TRAY_PREVIEW_SIZE_PX = getTrayIconSizePx(1);

const PREVIEW_BAR_TRACK_PX = 20;

function getPreviewBarLayout(fraction: number): { fillPercent: number; remainderPercent: number } {
  const { fillW, remainderDrawW } = getBarFillLayout(PREVIEW_BAR_TRACK_PX, fraction);
  return {
    fillPercent: (fillW / PREVIEW_BAR_TRACK_PX) * 100,
    remainderPercent: (remainderDrawW / PREVIEW_BAR_TRACK_PX) * 100,
  };
}

function ProviderIconMask({
  iconUrl,
  sizePx,
}: {
  iconUrl?: string;
  sizePx: number;
}) {
  if (iconUrl) {
    return (
      <div
        aria-hidden
        className="shrink-0 bg-current"
        style={{
          width: `${sizePx}px`,
          height: `${sizePx}px`,
          WebkitMaskImage: `url(${iconUrl})`,
          WebkitMaskSize: "contain",
          WebkitMaskRepeat: "no-repeat",
          WebkitMaskPosition: "center",
          maskImage: `url(${iconUrl})`,
          maskSize: "contain",
          maskRepeat: "no-repeat",
          maskPosition: "center",
        }}
      />
    );
  }
  return (
    <svg
      aria-hidden
      viewBox="0 0 26 26"
      className="shrink-0"
      style={{ width: `${sizePx}px`, height: `${sizePx}px` }}
    >
      <circle cx="13" cy="13" r="9" fill="none" stroke="currentColor" strokeWidth="3.5" opacity={0.3} />
    </svg>
  );
}

function MenubarIconStylePreview({
  style,
  isActive,
  traySettingsPreview,
}: {
  style: MenubarIconStyle;
  isActive: boolean;
  traySettingsPreview: TraySettingsPreview;
}) {
  if (style === "provider") {
    return (
      <div className="inline-flex items-center gap-0.5">
        <ProviderIconMask
          iconUrl={traySettingsPreview.providerIconUrl}
          sizePx={TRAY_PREVIEW_SIZE_PX}
        />
        <span className="text-[12px] font-semibold tabular-nums leading-none">
          {traySettingsPreview.providerPercentText}
        </span>
      </div>
    );
  }

  if (style === "bars") {
    const fractions = traySettingsPreview.bars.length > 0
      ? traySettingsPreview.bars.map((b) => b.fraction ?? 0)
      : [0.83, 0.7, 0.56];

    return (
      <div className="flex items-center">
        <div className="flex w-5 flex-col gap-0.5">
          {fractions.map((fraction, i) => {
            const { fillPercent, remainderPercent } = getPreviewBarLayout(fraction);
            return (
              <div
                key={i}
                className="relative h-1 rounded-sm"
                style={{ backgroundColor: "color-mix(in srgb, currentColor 15%, transparent)" }}
              >
                {remainderPercent > 0 && (
                  <span
                    aria-hidden
                    className="absolute inset-y-0 right-0"
                    style={{
                      width: `${remainderPercent}%`,
                      borderRadius: "1px 2px 2px 1px",
                      backgroundColor: "color-mix(in srgb, currentColor 20%, transparent)",
                    }}
                  />
                )}
                <div
                  className="h-1 bg-current"
                  style={{ width: `${fillPercent}%`, borderRadius: "2px 1px 1px 2px" }}
                />
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (style === "donut") {
    const fraction = traySettingsPreview.providerBars[0]?.fraction ?? 0;
    const clamped = Math.max(0, Math.min(1, fraction));
    return (
      <div className="inline-flex items-center gap-1">
        <ProviderIconMask
          iconUrl={traySettingsPreview.providerIconUrl}
          sizePx={TRAY_PREVIEW_SIZE_PX}
        />
        <svg
          aria-hidden
          viewBox="0 0 26 26"
          className="shrink-0"
          style={{ width: `${TRAY_PREVIEW_SIZE_PX}px`, height: `${TRAY_PREVIEW_SIZE_PX}px` }}
        >
          <circle
            cx="13"
            cy="13"
            r="9"
            fill="none"
            stroke="currentColor"
            strokeWidth="4"
            opacity={isActive ? 0.2 : 0.15}
          />
          {clamped > 0 && (
            <circle
              cx="13"
              cy="13"
              r="9"
              fill="none"
              stroke="currentColor"
              strokeWidth="4"
              strokeLinecap="butt"
              pathLength="100"
              strokeDasharray={`${Math.round(clamped * 100)} 100`}
              transform="rotate(-90 13 13)"
            />
          )}
        </svg>
      </div>
    );
  }

  return null;
}

function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from < 0 || to < 0 || from >= items.length || to >= items.length || from === to) {
    return items;
  }
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

interface SettingsPageProps {
  plugins: PluginConfig[];
  accounts?: ProviderAccount[];
  onAddAccount?: (input: AddAccountInput) => Promise<unknown>;
  onUpdateAccount?: (id: string, patch: AccountUpdatePatch) => Promise<unknown>;
  onRemoveAccount?: (id: string) => Promise<unknown>;
  onCaptureAccount?: (providerId: string, label?: string | null) => Promise<unknown>;
  onDiscoverAccounts?: (providerId: string) => Promise<DiscoveredAccount[]>;
  onReorder: (orderedIds: string[]) => void;
  onToggle: (id: string) => void;
  autoUpdateInterval: AutoUpdateIntervalMinutes;
  onAutoUpdateIntervalChange: (value: AutoUpdateIntervalMinutes) => void;
  themeMode: ThemeMode;
  onThemeModeChange: (value: ThemeMode) => void;
  displayMode: DisplayMode;
  onDisplayModeChange: (value: DisplayMode) => void;
  resetTimerDisplayMode: ResetTimerDisplayMode;
  onResetTimerDisplayModeChange: (value: ResetTimerDisplayMode) => void;
  timeFormatMode: TimeFormatMode;
  onTimeFormatModeChange: (value: TimeFormatMode) => void;
  menubarIconStyle: MenubarIconStyle;
  onMenubarIconStyleChange: (value: MenubarIconStyle) => void;
  menubarMetric: MenubarMetric;
  onMenubarMetricChange: (value: MenubarMetric) => void;
  traySettingsPreview: TraySettingsPreview;
  globalShortcut: GlobalShortcut;
  onGlobalShortcutChange: (value: GlobalShortcut) => void;
  startOnLogin: boolean;
  startOnLoginError?: string | null;
  onStartOnLoginChange: (value: boolean) => void;
  onShowAbout: () => void;
  onOpenDiagnostics: () => void;
}

export function SettingsPage({
  plugins,
  accounts = [],
  onAddAccount,
  onUpdateAccount,
  onRemoveAccount,
  onCaptureAccount,
  onDiscoverAccounts,
  onReorder,
  onToggle,
  autoUpdateInterval,
  onAutoUpdateIntervalChange,
  themeMode,
  onThemeModeChange,
  displayMode,
  onDisplayModeChange,
  resetTimerDisplayMode,
  onResetTimerDisplayModeChange,
  timeFormatMode,
  onTimeFormatModeChange,
  menubarIconStyle,
  onMenubarIconStyleChange,
  menubarMetric,
  onMenubarMetricChange,
  traySettingsPreview,
  globalShortcut,
  onGlobalShortcutChange,
  startOnLogin,
  startOnLoginError,
  onStartOnLoginChange,
  onShowAbout,
  onOpenDiagnostics,
}: SettingsPageProps) {
  const [tab, setTab] = useState<SettingsTab>("Display");
  const [providerFilter, setProviderFilter] = useState("");

  const filterLower = providerFilter.trim().toLowerCase();
  const visiblePlugins = plugins
    .map((plugin, index) => ({ plugin, index }))
    .filter(({ plugin }) => plugin.name.toLowerCase().includes(filterLower));

  function movePlugin(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= plugins.length) return;
    onReorder(moveItem(plugins, index, target).map((plugin) => plugin.id));
  }

  return (
    <div>
      <nav
        aria-label="Settings sections"
        className="flex flex-wrap gap-[3px] border-b border-qq-line px-2 py-1.5"
      >
        {SETTINGS_TABS.map((item) => (
          <QqButton
            key={item}
            variant="dim"
            aria-pressed={tab === item}
            className={cn("text-[12px]", tab === item && "bg-qq-lift text-qq-ink")}
            onClick={() => setTab(item)}
          >
            {item === "Tray" && isMac ? "Menu bar" : item}
          </QqButton>
        ))}
      </nav>

      <div className="px-3.5 pb-3.5 pt-1.5">
        {tab === "Display" && (
          <>
            <SettingRow
              label="Theme"
              hint={isMac ? "Follow macOS or choose a theme." : "Follow Windows or choose a theme."}
              htmlFor="setting-theme"
            >
              <QqSelect
                id="setting-theme"
                value={themeMode}
                aria-describedby="setting-theme-hint"
                onChange={(event) => onThemeModeChange(event.target.value as ThemeMode)}
              >
                {THEME_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </QqSelect>
            </SettingRow>

            <SettingRow
              label="Allowance"
              hint="Metric shown on provider rows."
              htmlFor="setting-allowance"
            >
              <QqSelect
                id="setting-allowance"
                value={displayMode}
                aria-describedby="setting-allowance-hint"
                onChange={(event) => onDisplayModeChange(event.target.value as DisplayMode)}
              >
                {DISPLAY_MODE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </QqSelect>
            </SettingRow>

            <SettingRow
              label="Reset labels"
              hint="Show time left or local clock time."
              htmlFor="setting-reset-labels"
            >
              <QqSelect
                id="setting-reset-labels"
                value={resetTimerDisplayMode}
                aria-describedby="setting-reset-labels-hint"
                onChange={(event) =>
                  onResetTimerDisplayModeChange(event.target.value as ResetTimerDisplayMode)
                }
              >
                {RESET_LABEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </QqSelect>
            </SettingRow>

            <SettingRow
              label="Clock format"
              hint="Applied to reset times."
              htmlFor="setting-clock-format"
            >
              <QqSelect
                id="setting-clock-format"
                value={timeFormatMode}
                aria-describedby="setting-clock-format-hint"
                onChange={(event) => onTimeFormatModeChange(event.target.value as TimeFormatMode)}
              >
                {TIME_FORMAT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {CLOCK_FORMAT_LABELS[option.value]}
                  </option>
                ))}
              </QqSelect>
            </SettingRow>

            <RowDensitySetting />
            <BalanceCurrencySetting />
          </>
        )}

        {tab === "Providers" && (
          <>
            <QqInput
              type="search"
              aria-label="Find a provider"
              placeholder="Find a provider"
              value={providerFilter}
              className="my-[7px]"
              onChange={(event) => setProviderFilter(event.target.value)}
            />
            {visiblePlugins.length === 0 ? (
              <p className="text-[12px] text-qq-muted">No matching providers</p>
            ) : (
              visiblePlugins.map(({ plugin, index }) => {
                const checkboxId = `toggle-${plugin.id}`;
                const disabledAtStart = index === 0;
                const disabledAtEnd = index === plugins.length - 1;
                return (
                  <div
                    key={plugin.id}
                    className="border-b border-qq-line"
                  >
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-[5px] py-[9px] text-[12px]">
                      <label
                        htmlFor={checkboxId}
                        className="flex min-w-0 cursor-pointer items-center gap-[5px] font-[640]"
                      >
                        <ProviderBrand iconUrl={plugin.iconUrl} brandColor={plugin.brandColor} />
                        <span className={cn("truncate", !plugin.enabled && "text-qq-muted")}>
                          {plugin.name}
                        </span>
                      </label>
                      <QqButton
                        variant="icon"
                        aria-label={`Move ${plugin.name} up`}
                        disabled={disabledAtStart}
                        onClick={() => movePlugin(index, -1)}
                      >
                        <ChevronUp className="h-4 w-4" aria-hidden="true" />
                      </QqButton>
                      <QqButton
                        variant="icon"
                        aria-label={`Move ${plugin.name} down`}
                        disabled={disabledAtEnd}
                        onClick={() => movePlugin(index, 1)}
                      >
                        <ChevronDown className="h-4 w-4" aria-hidden="true" />
                      </QqButton>
                      <QqCheckbox
                        id={checkboxId}
                        checked={plugin.enabled}
                        onChange={() => onToggle(plugin.id)}
                      />
                    </div>
                    {plugin.accountsSupported ? (
                      <ProviderAccounts
                        providerId={plugin.id}
                        providerName={plugin.name}
                        accounts={accounts.filter(
                          (account) => account.providerId === plugin.id
                        )}
                        onAddAccount={onAddAccount}
                        onUpdateAccount={onUpdateAccount}
                        onRemoveAccount={onRemoveAccount}
                        onCaptureAccount={onCaptureAccount}
                        onDiscoverAccounts={onDiscoverAccounts}
                      />
                    ) : null}
                  </div>
                );
              })
            )}
          </>
        )}

        {tab === "Tray" && (
          <>
            {isMac && (
              <SettingRow label="Menu bar icon" hint="What shows in the menu bar">
                <div
                  role="radiogroup"
                  aria-label="Menu bar icon style"
                  className="flex items-center gap-1"
                >
                  {MENUBAR_ICON_STYLE_OPTIONS.map((option) => {
                    const isActive = option.value === menubarIconStyle;
                    return (
                      <QqButton
                        key={option.value}
                        variant="secondary"
                        role="radio"
                        aria-label={option.label}
                        aria-checked={isActive}
                        className={cn(
                          "h-9 w-12 px-1",
                          isActive ? "bg-qq-lift text-qq-ink" : "text-qq-muted"
                        )}
                        onClick={() => onMenubarIconStyleChange(option.value)}
                      >
                        <MenubarIconStylePreview
                          style={option.value}
                          isActive={isActive}
                          traySettingsPreview={traySettingsPreview}
                        />
                      </QqButton>
                    );
                  })}
                </div>
              </SettingRow>
            )}

            <SettingRow
              label={isMac ? "Menu bar metric" : "Tray metric"}
              hint="Prefer weekly when a provider reports it."
              htmlFor="setting-tray-metric"
            >
              <QqSelect
                id="setting-tray-metric"
                value={menubarMetric}
                aria-describedby="setting-tray-metric-hint"
                onChange={(event) => onMenubarMetricChange(event.target.value as MenubarMetric)}
              >
                {MENUBAR_METRIC_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {TRAY_METRIC_LABELS[option.value]}
                  </option>
                ))}
              </QqSelect>
            </SettingRow>

            <SettingRow
              label={isMac ? "Menu bar tooltip" : "Tray tooltip"}
              hint={
                isMac
                  ? "Hover the menu bar icon to see enabled provider readings."
                  : "On Windows the tray icon stays the QuackQuota mark; hover shows enabled provider readings."
              }
            >
              <span
                className="inline-flex items-center gap-1.5 text-[13px] font-semibold tabular-nums"
                aria-label={`Current ${isMac ? "menu bar" : "tray"} reading: ${traySettingsPreview.providerPercentText}`}
              >
                <BrandMark size={16} alt="" />
                {traySettingsPreview.providerPercentText}
              </span>
            </SettingRow>
          </>
        )}

        {tab === "System" && (
          <>
            <SettingRow
              label="Refresh interval"
              hint="Continues while the panel is closed."
              htmlFor="setting-refresh-interval"
            >
              <QqSelect
                id="setting-refresh-interval"
                value={autoUpdateInterval}
                aria-describedby="setting-refresh-interval-hint"
                onChange={(event) =>
                  onAutoUpdateIntervalChange(Number(event.target.value) as AutoUpdateIntervalMinutes)
                }
              >
                {AUTO_UPDATE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </QqSelect>
            </SettingRow>

            <GlobalShortcutSection
              globalShortcut={globalShortcut}
              onGlobalShortcutChange={onGlobalShortcutChange}
            />

            <SettingRow
              label={isMac ? "Start at login" : "Start with Windows"}
              hint={
                isMac
                  ? "Open QuackQuota in the menu bar at login."
                  : "Open QuackQuota in the notification area."
              }
              htmlFor="setting-start-on-login"
            >
              <QqCheckbox
                id="setting-start-on-login"
                checked={startOnLogin}
                aria-describedby="setting-start-on-login-hint"
                onChange={(event) => onStartOnLoginChange(event.target.checked)}
              />
            </SettingRow>
            {startOnLoginError ? (
              <p role="alert" className="py-1 text-[11px] text-qq-critical">
                {startOnLoginError}
              </p>
            ) : null}

            <KeepWindowOpenSetting />

            <SettingRow
              label="Diagnostics"
              hint="Log path and where to change the log level."
            >
              <QqButton variant="secondary" onClick={onOpenDiagnostics}>
                View
              </QqButton>
            </SettingRow>

            <div className="pt-3">
              <QqButton variant="dim" onClick={onShowAbout}>
                About QuackQuota
              </QqButton>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
