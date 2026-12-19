import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { BrandMark } from "@/components/qq/brand-mark"
import { PanelHeader } from "@/components/qq/panel-header"
import { ProviderBrand, brandIconColor } from "@/components/qq/provider-brand"
import { QqButton } from "@/components/qq/qq-button"
import { QqCheckbox, QqInput, QqSelect } from "@/components/qq/qq-controls"
import { QuotaTrack } from "@/components/qq/quota-track"

vi.mock("@/lib/platform", () => ({ isMac: true, isWindows: false }))

vi.mock("@/hooks/use-dark-mode", () => ({
  useDarkMode: () => true,
}))

describe("QuackQuota shared components", () => {
  it("renders the brand mark with accessible alt text when provided", () => {
    render(<BrandMark alt="QuackQuota" size={40} />)
    const img = screen.getByRole("img", { name: "QuackQuota" })
    expect(img).toHaveAttribute("width", "40")
    expect(img.getAttribute("src")).toContain("data:image/svg+xml")
  })

  it("renders provider brand glyph masked in the brand color", () => {
    const { container } = render(
      <ProviderBrand iconUrl="/icon.svg" brandColor="#ff0000" />
    )
    const outer = container.firstElementChild as HTMLElement
    expect(outer).toHaveAttribute("aria-hidden", "true")
    expect(outer.style.color).toBe("rgb(255, 0, 0)")
    const glyph = outer.querySelector("i") as HTMLElement
    expect(glyph.style.maskImage).toContain("/icon.svg")
  })

  it("falls back to readable brand colors in dark mode", () => {
    expect(brandIconColor(undefined, true)).toBe("currentColor")
    expect(brandIconColor("#000000", true)).toBe("#ffffff")
    expect(brandIconColor("#ffffff", false)).toBe("currentColor")
    expect(brandIconColor("#336699", false)).toBe("#336699")
  })

  it("exposes accessible text for quota tracks with labels", () => {
    render(
      <div className="qq-tone-near">
        <QuotaTrack fraction={0.92} markerFraction={0.4} label="Claude session" valueText="92% used" size="detail" />
      </div>
    )
    const bar = screen.getByRole("progressbar", { name: "Claude session" })
    expect(bar).toHaveAttribute("aria-valuenow", "92")
    expect(bar).toHaveAttribute("aria-valuetext", "92% used")
    expect(bar.querySelector(".qq-track-fill")).toHaveStyle({ width: "92%" })
    expect(bar.querySelector(".qq-track-marker")).toHaveStyle({ left: "40%" })
  })

  it("hides decorative row tracks from assistive tech", () => {
    const { container } = render(<QuotaTrack fraction={0.5} />)
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true")
  })

  it("clamps out-of-range track values", () => {
    const { container } = render(<QuotaTrack fraction={4} markerFraction={-2} />)
    expect(container.querySelector(".qq-track-fill")).toHaveStyle({ width: "100%" })
    expect(container.querySelector(".qq-track-marker")).toHaveStyle({ left: "0%" })
  })

  it("renders buttons with variants and keyboard activation", async () => {
    const onClick = vi.fn()
    render(
      <QqButton variant="primary" onClick={onClick}>
        Continue
      </QqButton>
    )
    const button = screen.getByRole("button", { name: "Continue" })
    expect(button).toHaveAttribute("type", "button")
    button.focus()
    await userEvent.keyboard("{Enter}")
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it("renders native form controls", async () => {
    const onChange = vi.fn()
    const onSelect = vi.fn()
    render(
      <>
        <QqInput aria-label="Find a provider" placeholder="Find a provider" />
        <QqSelect aria-label="Density" defaultValue="compact" onChange={onSelect}>
          <option value="comfortable">Comfortable</option>
          <option value="compact">Compact</option>
        </QqSelect>
        <QqCheckbox aria-label="Enable Alpha" onChange={onChange} />
      </>
    )
    await userEvent.type(screen.getByLabelText("Find a provider"), "codex")
    expect(screen.getByLabelText("Find a provider")).toHaveValue("codex")
    await userEvent.selectOptions(screen.getByLabelText("Density"), "comfortable")
    expect(onSelect).toHaveBeenCalled()
    await userEvent.click(screen.getByLabelText("Enable Alpha"))
    expect(onChange).toHaveBeenCalled()
  })

  it("renders panel header with back, actions, settings and drag handle", async () => {
    const onBack = vi.fn()
    const onSettings = vi.fn()
    render(
      <PanelHeader
        title="Usage"
        subtitle="8 providers · 2 need attention"
        onBack={onBack}
        backLabel="Usage"
        onSettings={onSettings}
        settingsActive={false}
        actions={<span>Sorting</span>}
        dragHandleProps={{ title: "Drag to move", onDoubleClick: vi.fn() }}
      />
    )
    expect(screen.getByRole("heading", { name: "Usage" })).toHaveAttribute("id", "qq-view-title")
    expect(screen.getByText("8 providers · 2 need attention")).toBeInTheDocument()
    expect(screen.getByText("Sorting")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: /Usage/ }))
    expect(onBack).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole("button", { name: "Settings" }))
    expect(onSettings).toHaveBeenCalledTimes(1)
    expect(screen.getByTitle("Drag to move")).toHaveAttribute("aria-hidden", "true")
  })

  it("renders window controls inside the header when requested", () => {
    render(<PanelHeader title="Usage" showWindowControls />)
    expect(screen.getByRole("button", { name: "Keep window open" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Minimise to menu bar" })).toBeInTheDocument()
  })
})
