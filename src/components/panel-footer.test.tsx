import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { PanelFooter, type PanelFooterProps } from "@/components/panel-footer"
import type { UpdateStatus } from "@/hooks/use-app-update"

const idle: UpdateStatus = { status: "idle" }

function renderFooter(overrides: Partial<PanelFooterProps> = {}) {
  const props: PanelFooterProps = {
    enabledCount: 2,
    refreshing: false,
    lastCheckedAt: null,
    hasErrors: false,
    autoUpdateNextAt: null,
    updateStatus: idle,
    onUpdateInstall: vi.fn(),
    onUpdateCheck: vi.fn(),
    onRefreshAll: vi.fn(),
    onShowAbout: vi.fn(),
    ...overrides,
  }
  render(<PanelFooter {...props} />)
  return props
}

describe("PanelFooter", () => {
  it("shows No providers connected and hides Refresh when no providers are enabled", () => {
    renderFooter({ enabledCount: 0, autoUpdateNextAt: Date.now() + 60_000 })
    expect(screen.getByText("No providers connected")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Refresh usage" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "About QuackQuota" })).toBeInTheDocument()
  })

  it("shows refreshing status and disables Refresh while refreshing", async () => {
    const props = renderFooter({ refreshing: true, lastCheckedAt: Date.now() })
    expect(screen.getByText("Refreshing usage…")).toBeInTheDocument()
    const refresh = screen.getByRole("button", { name: "Refresh usage" })
    expect(refresh).toBeDisabled()
    await userEvent.click(refresh)
    expect(props.onRefreshAll).not.toHaveBeenCalled()
  })

  it("shows countdown in minutes when 60 seconds or more remain", () => {
    renderFooter({
      lastCheckedAt: Date.now() - 1000,
      autoUpdateNextAt: Date.now() + 5 * 60 * 1000,
    })
    expect(screen.getByText(/^Checked .+ · Next in 5m$/)).toBeInTheDocument()
  })

  it("shows countdown in seconds when under 60 seconds remain", () => {
    renderFooter({
      lastCheckedAt: Date.now() - 1000,
      autoUpdateNextAt: Date.now() + 5 * 1000,
    })
    expect(screen.getByText(/^Checked .+ · Next in 5s$/)).toBeInTheDocument()
  })

  it("shows Paused when automatic updates are off", () => {
    renderFooter({ lastCheckedAt: Date.now(), autoUpdateNextAt: null })
    expect(screen.getByText(/^Checked .+ · Paused$/)).toBeInTheDocument()
  })

  it("shows Last attempt without countdown when there are errors", () => {
    renderFooter({
      lastCheckedAt: Date.now(),
      hasErrors: true,
      autoUpdateNextAt: Date.now() + 5 * 60 * 1000,
    })
    const status = screen.getByText(/^Last attempt /)
    expect(status).toBeInTheDocument()
    expect(status.textContent).not.toContain("Next in")
    expect(status.textContent).not.toContain("Paused")
  })

  it("shows Waiting for usage when nothing has been checked yet", () => {
    renderFooter({ lastCheckedAt: null, hasErrors: false })
    expect(screen.getByText("Waiting for usage…")).toBeInTheDocument()
  })

  it("shows Update failed when nothing has been checked and there are errors", () => {
    renderFooter({ lastCheckedAt: null, hasErrors: true })
    expect(screen.getByText("Update failed")).toBeInTheDocument()
  })

  it("calls onRefreshAll when Refresh is clicked", async () => {
    const props = renderFooter()
    await userEvent.click(screen.getByRole("button", { name: "Refresh usage" }))
    expect(props.onRefreshAll).toHaveBeenCalledTimes(1)
  })

  it("disables Refresh with a visible countdown when all providers are cooling down", async () => {
    const props = renderFooter({
      refreshing: false,
      refreshEligible: false,
      refreshCooldownRemainingMs: 252_000,
    })
    const refresh = screen.getByRole("button", { name: "Refresh usage · Available in 4m 12s" })
    expect(refresh).toBeDisabled()
    expect(refresh).toHaveAttribute("title", "Available in 4m 12s")
    expect(screen.getByText("Refresh in 4m 12s")).toBeInTheDocument()
    await userEvent.click(refresh)
    expect(props.onRefreshAll).not.toHaveBeenCalled()
  })

  it("keeps Refresh enabled when another provider is eligible while one is loading or cooling", async () => {
    const props = renderFooter({
      refreshing: true,
      refreshEligible: true,
      refreshCooldownRemainingMs: 60_000,
    })
    const refresh = screen.getByRole("button", { name: "Refresh usage" })
    expect(refresh).toBeEnabled()
    expect(screen.getByText("Refreshing usage…")).toBeInTheDocument()
    await userEvent.click(refresh)
    expect(props.onRefreshAll).toHaveBeenCalledTimes(1)
  })

  it("disables Refresh with loading state when only loading providers block refresh", async () => {
    const props = renderFooter({
      refreshing: true,
      refreshEligible: false,
      refreshCooldownRemainingMs: 0,
    })
    const refresh = screen.getByRole("button", { name: "Refresh usage" })
    expect(refresh).toBeDisabled()
    expect(screen.queryByText(/^Refresh in/)).not.toBeInTheDocument()
    await userEvent.click(refresh)
    expect(props.onRefreshAll).not.toHaveBeenCalled()
  })

  it("calls onShowAbout when About is clicked", async () => {
    const props = renderFooter()
    await userEvent.click(screen.getByRole("button", { name: "About QuackQuota" }))
    expect(props.onShowAbout).toHaveBeenCalledTimes(1)
  })

  it("renders no update bar for idle, checking, or up-to-date states", () => {
    for (const updateStatus of [
      idle,
      { status: "checking" },
      { status: "up-to-date" },
    ] as UpdateStatus[]) {
      const { unmount } = render(
        <PanelFooter
          enabledCount={1}
          refreshing={false}
          lastCheckedAt={null}
          hasErrors={false}
          autoUpdateNextAt={null}
          updateStatus={updateStatus}
          onUpdateInstall={vi.fn()}
          onUpdateCheck={vi.fn()}
          onShowAbout={vi.fn()}
        />,
      )
      expect(screen.queryByText(/update/i, { selector: "div[role='status'] span" })).not.toBeInTheDocument()
      unmount()
    }
  })

  it("shows update ready bar with Restart to update button", async () => {
    const props = renderFooter({ updateStatus: { status: "ready" } })
    expect(screen.getByText("Update ready")).toBeInTheDocument()
    const restart = screen.getByRole("button", { name: "Restart to update" })
    await userEvent.click(restart)
    expect(props.onUpdateInstall).toHaveBeenCalledTimes(1)
  })

  it("shows download progress when known", () => {
    renderFooter({ updateStatus: { status: "downloading", progress: 42 } })
    expect(screen.getByText("Downloading update 42%")).toBeInTheDocument()
  })

  it("shows indeterminate download text when progress is unknown", () => {
    renderFooter({ updateStatus: { status: "downloading", progress: -1 } })
    expect(screen.getByText("Downloading update…")).toBeInTheDocument()
  })

  it("shows installing state", () => {
    renderFooter({ updateStatus: { status: "installing" } })
    expect(screen.getByText("Installing update…")).toBeInTheDocument()
  })

  it("shows retryable update check failure with Check again", async () => {
    const props = renderFooter({
      updateStatus: { status: "error", message: "Update check failed" },
    })
    expect(screen.getByText("Update check failed")).toBeInTheDocument()
    const retry = screen.getByRole("button", { name: "Check again" })
    await userEvent.click(retry)
    expect(props.onUpdateCheck).toHaveBeenCalledTimes(1)
  })

  it("shows generic update failure for other errors with Check again", async () => {
    const props = renderFooter({
      updateStatus: { status: "error", message: "Download interrupted" },
    })
    expect(screen.getByText("Update failed")).toBeInTheDocument()
    expect(screen.queryByText("Download interrupted")).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Check again" }))
    expect(props.onUpdateCheck).toHaveBeenCalledTimes(1)
  })

  it("exposes status regions for footer and active update bar", () => {
    renderFooter({ updateStatus: { status: "ready" } })
    const statuses = screen.getAllByRole("status")
    expect(statuses.length).toBe(2)
    expect(statuses.some((node) => node.textContent?.includes("Update ready"))).toBe(true)
    expect(statuses.some((node) => node.textContent?.includes("Waiting for usage"))).toBe(true)
  })
})
