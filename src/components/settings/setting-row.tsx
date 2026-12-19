import { useId, type ReactNode } from "react"
import { cn } from "@/lib/utils"

export type SettingRowProps = {
  label: ReactNode
  hint?: ReactNode
  htmlFor?: string
  hintId?: string
  className?: string
  controlClassName?: string
  children: ReactNode
}

export function SettingRow({
  label,
  hint,
  htmlFor,
  hintId,
  className,
  controlClassName,
  children,
}: SettingRowProps) {
  const generatedId = useId()
  const resolvedHintId = hint
    ? (hintId ?? (htmlFor ? `${htmlFor}-hint` : `${generatedId}-hint`))
    : undefined

  return (
    <div
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5 border-b border-qq-line py-[9px] text-[12px]",
        className
      )}
    >
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="font-[640]">
            {label}
          </label>
        ) : (
          <b className="font-[640]">{label}</b>
        )}
        {hint ? (
          <small
            id={resolvedHintId}
            className="mt-0.5 block text-[11px] text-qq-muted"
          >
            {hint}
          </small>
        ) : null}
      </div>
      <div
        className={cn(
          "flex items-center justify-end gap-1",
          controlClassName
        )}
      >
        {children}
      </div>
    </div>
  )
}
