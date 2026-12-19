import type { ButtonHTMLAttributes } from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const qqButtonVariants = cva(
  "inline-flex min-h-8 shrink-0 select-none items-center justify-center gap-1.5 rounded-[7px] px-2.5 py-[5px] text-[14px] font-semibold leading-[1.36] transition-colors disabled:cursor-default disabled:opacity-55",
  {
    variants: {
      variant: {
        primary: "bg-[#b4ebc9] text-[#123d2c] hover:bg-[#d1f7e1]",
        secondary:
          "border border-qq-line bg-qq-surface text-qq-ink hover:bg-qq-lift",
        dim: "text-qq-muted hover:bg-qq-lift hover:text-qq-ink",
        headerIcon:
          "inline-grid h-8 w-8 place-items-center rounded-[7px] p-0 text-qq-header-ink hover:bg-[#e5ffed24] aria-pressed:bg-[#e5ffed24]",
        icon: "inline-grid h-8 w-8 place-items-center rounded-[7px] p-0 text-qq-ink hover:bg-qq-lift aria-pressed:bg-qq-lift",
      },
    },
    defaultVariants: { variant: "secondary" },
  }
)

export type QqButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof qqButtonVariants>

export function QqButton({
  className,
  variant,
  type = "button",
  ...props
}: QqButtonProps) {
  return (
    <button
      type={type}
      className={cn(qqButtonVariants({ variant }), className)}
      {...props}
    />
  )
}
