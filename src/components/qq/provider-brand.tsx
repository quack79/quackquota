import { useDarkMode } from "@/hooks/use-dark-mode"
import { getRelativeLuminance } from "@/lib/color"
import { cn } from "@/lib/utils"

export function brandIconColor(brandColor: string | undefined, isDark: boolean): string {
  if (!brandColor) return "currentColor"
  const luminance = getRelativeLuminance(brandColor)
  if (isDark && luminance < 0.15) return "#ffffff"
  if (!isDark && luminance > 0.85) return "currentColor"
  return brandColor
}

export function ProviderBrand({
  iconUrl,
  brandColor,
  size = 25,
  className,
}: {
  iconUrl?: string
  brandColor?: string
  size?: number
  className?: string
}) {
  const isDark = useDarkMode()
  const color = brandIconColor(brandColor, isDark)
  const glyphSize = Math.max(10, Math.round(size * 0.64))

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-grid shrink-0 place-items-center rounded-[6px] bg-qq-surface",
        className
      )}
      style={{ width: size, height: size, color }}
    >
      {iconUrl ? (
        <i
          className="block"
          style={{
            width: glyphSize,
            height: glyphSize,
            backgroundColor: "currentColor",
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
      ) : null}
    </span>
  )
}
