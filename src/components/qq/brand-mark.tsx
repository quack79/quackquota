import markUrl from "../../../branding/quackquota-mark.svg"
import { cn } from "@/lib/utils"

export function BrandMark({
  size = 26,
  className,
  alt = "",
}: {
  size?: number
  className?: string
  alt?: string
}) {
  return (
    <img
      src={markUrl}
      width={size}
      height={size}
      alt={alt}
      draggable={false}
      className={cn("block shrink-0 select-none", className)}
    />
  )
}
