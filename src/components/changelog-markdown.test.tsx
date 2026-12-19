import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

const openerState = vi.hoisted(() => ({
  openUrlMock: vi.fn(() => Promise.resolve()),
}))

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: openerState.openUrlMock,
}))

import { ChangelogMarkdown } from "@/components/changelog-markdown"

describe("ChangelogMarkdown", () => {
  beforeEach(() => {
    openerState.openUrlMock.mockClear()
  })

  it("renders paragraphs, headings, list items, and separators", () => {
    render(
      <ChangelogMarkdown content={"Intro\n\n---\n## Heading\n### Subheading\n- first item\n* second item\n\nOutro"} />,
    )
    expect(screen.getByText("Intro")).toBeInTheDocument()
    expect(screen.getByText("Heading")).toBeInTheDocument()
    expect(screen.getByText("Subheading")).toBeInTheDocument()
    expect(screen.getByText("first item")).toBeInTheDocument()
    expect(screen.getByText("second item")).toBeInTheDocument()
    expect(screen.getByText("Outro")).toBeInTheDocument()
    expect(document.querySelector("hr")).toBeTruthy()
  })

  it("renders bold and italic text", () => {
    render(<ChangelogMarkdown content={"**bold** and *italic* and __strong__"} />)
    expect(screen.getByText("bold").closest("strong")).toBeTruthy()
    expect(screen.getByText("italic").closest("em")).toBeTruthy()
    expect(screen.getByText("strong").closest("strong")).toBeTruthy()
  })

  it("opens markdown links and plain URLs", async () => {
    render(
      <ChangelogMarkdown
        content={"See [docs](https://example.com/docs) and https://example.com/plain"}
      />,
    )
    await userEvent.click(screen.getByRole("button", { name: "docs" }))
    expect(openerState.openUrlMock).toHaveBeenCalledWith("https://example.com/docs")

    openerState.openUrlMock.mockClear()
    await userEvent.click(
      screen.getByRole("button", { name: "https://example.com/plain" }),
    )
    expect(openerState.openUrlMock).toHaveBeenCalledWith("https://example.com/plain")
  })

  it("links PR numbers, users, and 7-character commit hashes", async () => {
    render(<ChangelogMarkdown content={"PR #123 by @user in commit abcdef1"} />)

    await userEvent.click(screen.getByRole("button", { name: "#123" }))
    expect(openerState.openUrlMock).toHaveBeenCalledWith(
      "https://github.com/quack79/quackquota/pull/123",
    )

    openerState.openUrlMock.mockClear()
    await userEvent.click(screen.getByRole("button", { name: "@user" }))
    expect(openerState.openUrlMock).toHaveBeenCalledWith("https://github.com/user")

    openerState.openUrlMock.mockClear()
    await userEvent.click(screen.getByRole("button", { name: "abcdef1" }))
    expect(openerState.openUrlMock).toHaveBeenCalledWith(
      "https://github.com/quack79/quackquota/commit/abcdef1",
    )
  })

  it("does not treat non-hash words as commit links", () => {
    render(<ChangelogMarkdown content={"word abcdefg stays text"} />)
    expect(screen.queryByRole("button", { name: "abcdefg" })).not.toBeInTheDocument()
    expect(screen.getByText(/abcdefg stays text/)).toBeInTheDocument()
  })

  it("handles empty content without crashing", () => {
    const { container } = render(<ChangelogMarkdown content="" />)
    expect(container.querySelector("div")).toBeTruthy()
  })

  it("logs errors when opening a link fails", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    openerState.openUrlMock.mockImplementationOnce(() =>
      Promise.reject(new Error("fail")),
    )

    render(<ChangelogMarkdown content={"[docs](https://example.com/docs)"} />)
    await userEvent.click(screen.getByRole("button", { name: "docs" }))
    await Promise.resolve()

    expect(consoleSpy).toHaveBeenCalled()
    consoleSpy.mockRestore()
  })
})
