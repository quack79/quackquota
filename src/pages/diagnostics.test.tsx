import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}))

import { invoke } from "@tauri-apps/api/core"
vi.mock("@/lib/platform", () => ({ isMac: true, isWindows: false }))

import { DiagnosticsPage } from "@/pages/diagnostics"

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard")

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true })
}

afterEach(() => {
  if (originalClipboard) {
    Object.defineProperty(navigator, "clipboard", originalClipboard)
  } else {
    Reflect.deleteProperty(navigator, "clipboard")
  }
})

describe("DiagnosticsPage", () => {
  it("loads and shows the log path with the static log level", async () => {
    Reflect.deleteProperty(navigator, "clipboard")
    vi.mocked(invoke).mockResolvedValue("C:\\Users\\me\\AppData\\Local\\QuackQuota\\quackquota.log")
    render(<DiagnosticsPage />)

    expect(invoke).toHaveBeenCalledWith("get_log_path")
    expect(screen.getByText("Log level")).toBeInTheDocument()
    expect(screen.getByText("Error")).toBeInTheDocument()
    expect(
      screen.getByText(
        "Errors only by default. Change it from the menu bar icon's right-click menu under Debug Level."
      )
    ).toBeInTheDocument()

    const code = await screen.findByText(
      "C:\\Users\\me\\AppData\\Local\\QuackQuota\\quackquota.log"
    )
    expect(code.tagName).toBe("CODE")
    expect(code).toHaveClass("break-all", "select-text")
    expect(screen.queryByRole("button", { name: "Copy log path" })).toBeNull()
  })

  it("shows a loading status until the log path resolves", async () => {
    Reflect.deleteProperty(navigator, "clipboard")
    const { promise, resolve: resolvePath } = Promise.withResolvers<string>()
    vi.mocked(invoke).mockReturnValue(promise)
    render(<DiagnosticsPage />)

    const status = screen.getByRole("status")
    expect(status).toHaveTextContent("Loading log path…")
    resolvePath("/tmp/quackquota.log")
    expect(await screen.findByText("/tmp/quackquota.log")).toBeInTheDocument()
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("shows an error when the log path cannot be read", async () => {
    Reflect.deleteProperty(navigator, "clipboard")
    vi.mocked(invoke).mockRejectedValue(new Error("no log path"))
    render(<DiagnosticsPage />)

    expect(await screen.findByText("Could not read the log path.")).toBeInTheDocument()
    expect(screen.queryByText("Loading log path…")).toBeNull()
    expect(screen.queryByRole("button", { name: "Copy log path" })).toBeNull()
  })

  it("copies the log path and reports success", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText })
    vi.mocked(invoke).mockResolvedValue("/tmp/quackquota.log")
    render(<DiagnosticsPage />)

    const copyButton = await screen.findByRole("button", { name: "Copy log path" })
    await userEvent.click(copyButton)
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("/tmp/quackquota.log"))
    expect(await screen.findByText("Copied log path.")).toBeInTheDocument()
  })

  it("reports copy failures", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"))
    setClipboard({ writeText })
    vi.mocked(invoke).mockResolvedValue("/tmp/quackquota.log")
    render(<DiagnosticsPage />)

    const copyButton = await screen.findByRole("button", { name: "Copy log path" })
    await userEvent.click(copyButton)
    expect(await screen.findByText("Could not copy the log path.")).toBeInTheDocument()
  })
})
