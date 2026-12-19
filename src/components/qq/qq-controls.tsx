import type {
  InputHTMLAttributes,
  SelectHTMLAttributes,
} from "react"
import { cn } from "@/lib/utils"

export function QqSelect({
  className,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "min-h-8 max-w-full rounded-[6px] border border-qq-line bg-qq-surface px-1.5 py-1 text-[13px] font-medium text-qq-ink",
        className
      )}
      {...props}
    />
  )
}

export function QqInput({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "min-h-8 w-full rounded-[6px] border border-qq-line bg-qq-surface px-2 py-1 text-[13px] text-qq-ink placeholder:text-qq-muted",
        className
      )}
      {...props}
    />
  )
}

export function QqCheckbox({
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  return (
    <input
      type="checkbox"
      className={cn(
        "h-[17px] w-[17px] shrink-0 cursor-pointer accent-[var(--qq-green)] disabled:cursor-default",
        className
      )}
      {...props}
    />
  )
}
