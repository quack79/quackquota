import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import type { SettingsPluginState } from "@/hooks/app/use-settings-plugin-list"
vi.mock("@/lib/platform", () => ({ isMac: true, isWindows: false }))

import { Onboarding } from "@/components/onboarding"

vi.mock("@/hooks/use-dark-mode", () => ({
  useDarkMode: () => true,
}))

const plugins: SettingsPluginState[] = [
  { id: "codex", name: "Codex", enabled: false, iconUrl: "/codex.svg", brandColor: "#10a37f" },
  { id: "cursor", name: "Cursor", enabled: true, iconUrl: "/cursor.svg", brandColor: "#000000" },
  { id: "claude", name: "Claude", enabled: false, iconUrl: "/claude.svg" },
]

describe("Onboarding", () => {
  it("shows the landing copy and moves to provider choice", async () => {
    const user = userEvent.setup()
    const onSetEnabled = vi.fn()
    render(<Onboarding plugins={plugins} onSetEnabled={onSetEnabled} />)

    expect(screen.getByRole("heading", { name: "Get your quotas in a row." })).toBeInTheDocument()
    expect(
      screen.getByText(
        "Choose the AI tools you use. QuackQuota reads usage from supported sign-ins and shows it in the menu bar."
      )
    ).toBeInTheDocument()
    expect(screen.getByText("Open the panel anytime with Cmd + Shift + U.")).toBeInTheDocument()
    expect(screen.queryByText("Explore sample usage")).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Choose providers" }))
    expect(screen.getByRole("heading", { name: "Choose providers" })).toBeInTheDocument()
    expect(
      screen.getByText(
        "Start with tools you're already signed in to. You can add more from Settings."
      )
    ).toBeInTheDocument()
    expect(onSetEnabled).not.toHaveBeenCalled()
  })

  it("preselects enabled providers and toggles them by clicking labels", async () => {
    const user = userEvent.setup()
    render(<Onboarding plugins={plugins} onSetEnabled={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Choose providers" }))

    expect(screen.getByRole("checkbox", { name: "Codex" })).not.toBeChecked()
    expect(screen.getByRole("checkbox", { name: "Cursor" })).toBeChecked()
    expect(screen.getByRole("checkbox", { name: "Claude" })).not.toBeChecked()

    await user.click(screen.getByText("Codex"))
    expect(screen.getByRole("checkbox", { name: "Codex" })).toBeChecked()

    await user.click(screen.getByRole("checkbox", { name: "Cursor" }))
    expect(screen.getByRole("checkbox", { name: "Cursor" })).not.toBeChecked()
  })

  it("disables Continue when no providers are selected", async () => {
    const user = userEvent.setup()
    const noneEnabled = plugins.map((plugin) => ({ ...plugin, enabled: false }))
    render(<Onboarding plugins={noneEnabled} onSetEnabled={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Choose providers" }))

    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled()
    await user.click(screen.getByRole("checkbox", { name: "Claude" }))
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled()
  })

  it("calls onSetEnabled once with selected ids in plugin order", async () => {
    const user = userEvent.setup()
    const onSetEnabled = vi.fn()
    render(<Onboarding plugins={plugins} onSetEnabled={onSetEnabled} />)
    await user.click(screen.getByRole("button", { name: "Choose providers" }))

    await user.click(screen.getByRole("checkbox", { name: "Claude" }))
    await user.click(screen.getByRole("checkbox", { name: "Codex" }))
    await user.click(screen.getByRole("button", { name: "Continue" }))

    expect(onSetEnabled).toHaveBeenCalledTimes(1)
    expect(onSetEnabled).toHaveBeenCalledWith(["codex", "cursor", "claude"])
  })

  it("returns to the landing step with Back", async () => {
    const user = userEvent.setup()
    render(<Onboarding plugins={plugins} onSetEnabled={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Choose providers" }))
    await user.click(screen.getByRole("button", { name: "Back" }))

    expect(screen.getByRole("heading", { name: "Get your quotas in a row." })).toBeInTheDocument()
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()
  })
})
