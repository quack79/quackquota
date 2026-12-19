import { useMemo } from "react";
import { Hourglass, RefreshCw } from "lucide-react";
import type { UpdateStatus } from "@/hooks/use-app-update";
import { useNowTicker } from "@/hooks/use-now-ticker";
import { formatRefreshCooldown } from "@/lib/refresh-eligibility";
import type { TimeFormatMode } from "@/lib/settings";
import { formatClockTime } from "@/lib/quota-view";

export interface PanelFooterProps {
  enabledCount: number;
  refreshing: boolean;
  lastCheckedAt: number | null;
  hasErrors: boolean;
  autoUpdateNextAt: number | null;
  timeFormatMode?: TimeFormatMode;
  updateStatus: UpdateStatus;
  onUpdateInstall: () => void;
  onUpdateCheck: () => void;
  onRefreshAll?: () => void;
  refreshEligible?: boolean;
  refreshCooldownRemainingMs?: number;
  onShowAbout: () => void;
}

const UPDATE_BAR_CLASS =
  "flex flex-none items-center justify-between gap-2 border-t border-qq-line bg-qq-surface px-3 py-1.5 text-[12px] text-qq-soon";

const UPDATE_BUTTON_CLASS =
  "min-h-6 font-semibold underline underline-offset-[3px]";

function UpdateBar({
  updateStatus,
  onUpdateInstall,
  onUpdateCheck,
}: Pick<PanelFooterProps, "updateStatus" | "onUpdateInstall" | "onUpdateCheck">) {
  switch (updateStatus.status) {
    case "ready":
      return (
        <div role="status" className={UPDATE_BAR_CLASS}>
          <span>Update ready</span>
          <button
            type="button"
            onClick={onUpdateInstall}
            className={UPDATE_BUTTON_CLASS}
          >
            Restart to update
          </button>
        </div>
      );
    case "downloading":
      return (
        <div role="status" className={UPDATE_BAR_CLASS}>
          <span>
            {updateStatus.progress >= 0
              ? `Downloading update ${updateStatus.progress}%`
              : "Downloading update…"}
          </span>
        </div>
      );
    case "installing":
      return (
        <div role="status" className={UPDATE_BAR_CLASS}>
          <span>Installing update…</span>
        </div>
      );
    case "error":
      return (
        <div role="status" className={UPDATE_BAR_CLASS}>
          <span>
            {updateStatus.message === "Update check failed"
              ? "Update check failed"
              : "Update failed"}
          </span>
          <button
            type="button"
            onClick={onUpdateCheck}
            className={UPDATE_BUTTON_CLASS}
          >
            Check again
          </button>
        </div>
      );
    default:
      return null;
  }
}

export function PanelFooter({
  enabledCount,
  refreshing,
  lastCheckedAt,
  hasErrors,
  autoUpdateNextAt,
  timeFormatMode = "auto",
  updateStatus,
  onUpdateInstall,
  onUpdateCheck,
  onRefreshAll,
  refreshEligible,
  refreshCooldownRemainingMs = 0,
  onShowAbout,
}: PanelFooterProps) {
  const countdownEnabled = !hasErrors && autoUpdateNextAt !== null;
  const now = useNowTicker({
    enabled: countdownEnabled,
    resetKey: autoUpdateNextAt,
  });

  const canRefresh = refreshEligible ?? !refreshing;
  const refreshCoolingDown =
    enabledCount > 0 && !canRefresh && refreshCooldownRemainingMs > 0;
  const refreshLoading = !canRefresh && !refreshCoolingDown;
  const refreshCooldownLabel = refreshCoolingDown
    ? formatRefreshCooldown(refreshCooldownRemainingMs)
    : null;
  const refreshText = refreshCooldownLabel
    ? `Refresh in ${refreshCooldownLabel.replace(/^Available in /, "")}`
    : "Refresh";

  const countdown = useMemo(() => {
    if (autoUpdateNextAt === null) return null;
    const remainingMs = Math.max(0, autoUpdateNextAt - now);
    const totalSeconds = Math.ceil(remainingMs / 1000);
    if (totalSeconds >= 60) {
      return `${Math.ceil(totalSeconds / 60)}m`;
    }
    return `${totalSeconds}s`;
  }, [autoUpdateNextAt, now]);

  let statusText: string;
  if (enabledCount === 0) {
    statusText = "No providers connected";
  } else if (refreshing) {
    statusText = "Refreshing usage…";
  } else if (lastCheckedAt !== null) {
    const prefix = hasErrors ? "Last attempt" : "Checked";
    statusText = `${prefix} ${formatClockTime(lastCheckedAt, timeFormatMode)}`;
    if (!hasErrors) {
      if (countdown !== null) {
        statusText += ` · Next in ${countdown}`;
      } else if (autoUpdateNextAt === null) {
        statusText += " · Paused";
      }
    }
  } else {
    statusText = hasErrors ? "Update failed" : "Waiting for usage…";
  }

  return (
    <>
      <UpdateBar
        updateStatus={updateStatus}
        onUpdateInstall={onUpdateInstall}
        onUpdateCheck={onUpdateCheck}
      />
      <div className="flex min-h-[41px] flex-none items-center justify-between gap-[7px] border-t border-qq-line px-[11px] py-1 text-[11px] text-qq-muted">
        <span role="status" className="min-w-0 truncate">
          {statusText}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {enabledCount > 0 && (
            <button
              type="button"
              onClick={(event) => {
                event.currentTarget.blur();
                onRefreshAll?.();
              }}
              className="inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-[7px] px-1 py-0.5 font-semibold text-qq-muted transition-colors hover:bg-qq-lift hover:text-qq-ink disabled:opacity-55"
              aria-label={
                refreshCooldownLabel
                  ? `Refresh usage · ${refreshCooldownLabel}`
                  : "Refresh usage"
              }
              title={refreshCooldownLabel ?? undefined}
              disabled={!canRefresh}
            >
              {refreshCoolingDown ? (
                <Hourglass className="h-3 w-3" aria-hidden="true" />
              ) : (
                <RefreshCw
                  className={refreshLoading ? "h-3 w-3 animate-spin" : "h-3 w-3"}
                  aria-hidden="true"
                />
              )}
              {refreshText}
            </button>
          )}
          <button
            type="button"
            onClick={onShowAbout}
            className="inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-[7px] px-1 py-0.5 font-semibold text-qq-muted transition-colors hover:bg-qq-lift hover:text-qq-ink disabled:opacity-55"
            aria-label="About QuackQuota"
          >
            About
          </button>
        </div>
      </div>
    </>
  );
}
