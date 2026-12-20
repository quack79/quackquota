import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { UpdateStatus } from "@/hooks/use-app-update"

const openerState = vi.hoisted(() => ({
  openUrlMock: vi.fn(() => Promise.resolve()),
}))

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: openerState.openUrlMock,
}))

vi.mock("@/lib/platform", () => ({ isMac: true, isWindows: false }))

import { AboutPage, type AboutPageProps } from "@/pages/about"

function renderAbout(overrides: Partial<AboutPageProps> = {}) {
  const props: AboutPageProps = {
    version: "0.6.38",
    updateStatus: { status: "idle" },
    onCheckForUpdates: vi.fn(),
    onShowChangelog: vi.fn(),
    ...overrides,
  }
  render(<AboutPage {...props} />)
  return props
}

describe("AboutPage", () => {
  beforeEach(() => {
    openerState.openUrlMock.mockClear()
  })

  it("renders the brand, tagline, version, license, and platform subtitle", () => {
    renderAbout()
    expect(screen.getByAltText("QuackQuota")).toBeInTheDocument()
    expect(screen.getByText("QuackQuota")).toBeInTheDocument()
    expect(screen.getByText("Get your quotas in a row.")).toBeInTheDocument()
    expect(screen.getByText(/Version 0\.6\.38 · MIT license/)).toBeInTheDocument()
    expect(screen.getByText(/AI usage monitoring for macOS\./)).toBeInTheDocument()
  })

  it("states it is an unofficial fork and links to upstream OpenUsage", async () => {
    renderAbout()
    expect(screen.getByText(/An unofficial fork of/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "OpenUsage" }))
    expect(openerState.openUrlMock).toHaveBeenCalledWith(
      "https://github.com/robinebers/openusage",
    )
  })

  it("links to the fork repository on GitHub", async () => {
    renderAbout()
    await userEvent.click(
      screen.getByRole("button", { name: "Source and issues on GitHub" }),
    )
    expect(openerState.openUrlMock).toHaveBeenCalledWith(
      "https://github.com/quack79/quackquota",
    )
  })

  it("opens the changelog when What's new is clicked", async () => {
    const props = renderAbout()
    await userEvent.click(screen.getByRole("button", { name: "What's new" }))
    expect(props.onShowChangelog).toHaveBeenCalledTimes(1)
  })

  it("asks for an update check when Check for updates is clicked", async () => {
    const props = renderAbout()
    await userEvent.click(screen.getByRole("button", { name: "Check for updates" }))
    expect(props.onCheckForUpdates).toHaveBeenCalledTimes(1)
  })

  it("leaves feedback empty while idle", () => {
    renderAbout()
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
  })

  it.each<[string, UpdateStatus, string]>([
    ["checking", { status: "checking" }, "Checking for updates…"],
    ["up-to-date", { status: "up-to-date" }, "You're up to date."],
    [
      "ready",
      { status: "ready" },
      "An update is ready to install. Use Restart to update in the footer.",
    ],
    [
      "downloading with progress",
      { status: "downloading", progress: 40 },
      "Downloading update 40%…",
    ],
    [
      "downloading without progress",
      { status: "downloading", progress: -1 },
      "Downloading update…",
    ],
    ["installing", { status: "installing" }, "Installing update…"],
    [
      "default check failure",
      { status: "error", message: "Update check failed" },
      "Couldn't check for updates.",
    ],
    [
      "other failure",
      { status: "error", message: "Network unreachable" },
      "Update check failed: Network unreachable",
    ],
  ])("shows feedback for %s", (_label, updateStatus, expected) => {
    renderAbout({ updateStatus })
    expect(screen.getByRole("status")).toHaveTextContent(expected)
  })

  it("logs errors when opening the fork link fails", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    openerState.openUrlMock.mockImplementationOnce(() =>
      Promise.reject(new Error("fail")),
    )

    renderAbout()
    await userEvent.click(
      screen.getByRole("button", { name: "Source and issues on GitHub" }),
    )
    await Promise.resolve()

    expect(consoleSpy).toHaveBeenCalled()
    consoleSpy.mockRestore()
  })
})
