import { useEffect, useState } from "react"
import { openUrl } from "@tauri-apps/plugin-opener"
import { BrandMark } from "@/components/qq/brand-mark"
import { QqButton } from "@/components/qq/qq-button"
import type { UpdateStatus } from "@/hooks/use-app-update"
import { isWindows } from "@/lib/platform"

export interface AboutPageProps {
  version: string
  updateStatus: UpdateStatus
  onCheckForUpdates: () => void
  onShowChangelog: () => void
}

function describeUpdateStatus(status: UpdateStatus): string {
  switch (status.status) {
    case "checking":
      return "Checking for updates…"
    case "up-to-date":
      return "You're up to date."
    case "ready":
      return "An update is ready to install. Use Restart to update in the footer."
    case "downloading":
      return status.progress >= 0
        ? `Downloading update ${status.progress}%…`
        : "Downloading update…"
    case "installing":
      return "Installing update…"
    case "error":
      return status.message === "Update check failed"
        ? "Couldn't check for updates."
        : `Update check failed: ${status.message}`
    default:
      return ""
  }
}

export function AboutPage({
  version,
  updateStatus,
  onCheckForUpdates,
  onShowChangelog,
}: AboutPageProps): React.JSX.Element {
  const [asked, setAsked] = useState(false)

  useEffect(() => {
    if (updateStatus.status !== "idle") {
      setAsked(true)
    }
  }, [updateStatus])

  const feedback =
    asked || updateStatus.status !== "idle"
      ? describeUpdateStatus(updateStatus)
      : ""

  return (
    <div className="grid w-full place-items-start gap-3 px-[18px] py-5">
      <BrandMark size={57} alt="QuackQuota" />
      <h3 className="text-[21px] font-[670] leading-[1.17] tracking-[-0.025em]">
        QuackQuota
      </h3>
      <p className="max-w-[38ch] text-[13px] text-qq-muted">
        Get your quotas in a row.
      </p>
      <p className="max-w-[38ch] text-[13px] text-qq-muted">
        Version {version} · MIT license
        <br />
        AI usage monitoring for {isWindows ? "Windows" : "macOS"}.
      </p>
      <p className="max-w-[38ch] text-[13px] text-qq-muted">
        An unofficial fork of{" "}
        <button
          type="button"
          onClick={() =>
            openUrl("https://github.com/robinebers/openusage").catch(console.error)
          }
          className="text-qq-green underline underline-offset-[3px]"
        >
          OpenUsage
        </button>{" "}
        by Robin Ebers.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <QqButton variant="primary" onClick={onShowChangelog}>
          What's new
        </QqButton>
        <QqButton
          variant="secondary"
          onClick={() => {
            setAsked(true)
            onCheckForUpdates()
          }}
        >
          Check for updates
        </QqButton>
      </div>
      <p id="qq-feedback" role="status" className="text-[12px] text-qq-muted">
        {feedback}
      </p>
      <button
        type="button"
        onClick={() =>
          openUrl("https://github.com/quack79/quackquota").catch(console.error)
        }
        className="text-[13px] text-qq-green underline underline-offset-[3px]"
      >
        Source and issues on GitHub
      </button>
    </div>
  )
}
