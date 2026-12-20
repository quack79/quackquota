import type { HTMLAttributes, ReactNode, Ref } from "react"
import { ChevronLeft, Settings as SettingsIcon } from "lucide-react"
import { WindowControls } from "@/components/window-controls"
import { BrandMark } from "@/components/qq/brand-mark"
import { QqButton } from "@/components/qq/qq-button"

export type PanelHeaderProps = {
  title: string
  subtitle?: string
  onBack?: () => void
  backLabel?: string
  onSettings?: () => void
  settingsActive?: boolean
  actions?: ReactNode
  titleRef?: Ref<HTMLHeadingElement>
  dragHandleProps?: HTMLAttributes<HTMLDivElement>
  showWindowControls?: boolean
}

export function PanelHeader({
  title,
  subtitle,
  onBack,
  backLabel = "Usage",
  onSettings,
  settingsActive = false,
  actions,
  titleRef,
  dragHandleProps,
  showWindowControls = false,
}: PanelHeaderProps) {
  return (
    <header className="qq-header flex-none bg-qq-header px-[13px] pb-[14px] pt-2 text-qq-header-ink">
      <div className="flex min-h-[34px] items-center gap-2">
        <div className="flex items-center gap-2 font-[650] tracking-[0.005em]">
          <BrandMark size={26} />
          <span>QuackQuota</span>
        </div>
        {dragHandleProps ? (
          <div
            {...dragHandleProps}
            aria-hidden="true"
            className="grid min-h-[30px] flex-1 cursor-grab place-items-center active:cursor-grabbing"
          >
            <i className="h-[3px] w-[29px] rounded-lg bg-[#e1fbeb55]" />
          </div>
        ) : (
          <div className="flex-1" />
        )}
        <div className="flex items-center gap-2">
          {showWindowControls ? <WindowControls /> : null}
          {onSettings ? (
            <QqButton
              variant="headerIcon"
              aria-label="Settings"
              aria-pressed={settingsActive}
              title="Settings"
              onClick={onSettings}
            >
              <SettingsIcon className="h-4 w-4" />
            </QqButton>
          ) : null}
        </div>
      </div>
      <div className="mx-[3px] mt-[9px] flex min-w-0 items-center justify-between gap-2">
        <div className="min-w-0">
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              className="mb-0 inline-flex min-h-6 items-center gap-1 rounded-[4px] text-[13px] font-semibold text-qq-header-sub transition-colors hover:text-white"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              {backLabel}
            </button>
          ) : null}
          <h2
            ref={titleRef}
            id="qq-view-title"
            tabIndex={-1}
            className="text-[24px] font-[670] leading-[1.17] tracking-[-0.027em] outline-none"
          >
            {title}
          </h2>
          {subtitle ? (
            <p className="mt-[3px] text-[12px] text-qq-header-sub">{subtitle}</p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 items-center gap-2">{actions}</div>
        ) : null}
      </div>
    </header>
  )
}
