import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(),
  openUrl: vi.fn(),
  loadDismissed: vi.fn(),
  saveDismissed: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  isTauri: mocks.isTauri,
}))

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: mocks.openUrl,
}))

vi.mock("@/lib/settings", () => ({
  loadLegacyQuotaQuackNoticeDismissed: mocks.loadDismissed,
  saveLegacyQuotaQuackNoticeDismissed: mocks.saveDismissed,
}))

import { LegacyInstallNotice } from "@/components/legacy-install-notice"

const NOTICE_TEXT =
  "QuotaQuack is still installed. QuackQuota has replaced it and copied your settings, so you can remove the old app."

describe("LegacyInstallNotice", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isTauri.mockReturnValue(true)
    mocks.invoke.mockResolvedValue({ installed: true })
    mocks.loadDismissed.mockResolvedValue(false)
    mocks.saveDismissed.mockResolvedValue(undefined)
    mocks.openUrl.mockResolvedValue(undefined)
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("stays hidden outside Tauri without invoking the command", async () => {
    mocks.isTauri.mockReturnValue(false)
    render(<LegacyInstallNotice />)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(mocks.loadDismissed).not.toHaveBeenCalled()
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("stays hidden when QuotaQuack is not installed", async () => {
    mocks.invoke.mockResolvedValue({ installed: false })
    render(<LegacyInstallNotice />)

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("get_legacy_quotaquack_install")
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(mocks.loadDismissed).not.toHaveBeenCalled()
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("stays hidden when the notice was dismissed", async () => {
    mocks.loadDismissed.mockResolvedValue(true)
    render(<LegacyInstallNotice />)

    await waitFor(() => expect(mocks.loadDismissed).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("shows the exact note when QuotaQuack is installed and not dismissed", async () => {
    render(<LegacyInstallNotice />)

    const notice = await screen.findByRole("status")
    expect(notice).toHaveTextContent(NOTICE_TEXT)
    expect(screen.getByRole("button", { name: "Open Installed apps" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument()
  })

  it("opens installed apps without dismissing the notice", async () => {
    render(<LegacyInstallNotice />)

    fireEvent.click(await screen.findByRole("button", { name: "Open Installed apps" }))

    await waitFor(() =>
      expect(mocks.openUrl).toHaveBeenCalledWith("ms-settings:appsfeatures")
    )
    expect(mocks.saveDismissed).not.toHaveBeenCalled()
    expect(screen.getByRole("status")).toBeInTheDocument()
  })

  it("dismisses and hides the notice when saving succeeds", async () => {
    render(<LegacyInstallNotice />)

    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }))

    await waitFor(() => expect(mocks.saveDismissed).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument())
  })

  it("keeps the notice visible and logs when saving dismissal fails", async () => {
    mocks.saveDismissed.mockRejectedValue(new Error("disk full"))
    render(<LegacyInstallNotice />)

    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }))

    await waitFor(() => expect(console.error).toHaveBeenCalled())
    expect(screen.getByRole("status")).toBeInTheDocument()
  })

  it("stays hidden and logs when checking the legacy install fails", async () => {
    mocks.invoke.mockRejectedValue(new Error("command failed"))
    render(<LegacyInstallNotice />)

    await waitFor(() => expect(console.error).toHaveBeenCalled())
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })
})
