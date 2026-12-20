import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Release } from "@/hooks/use-changelog"

const openerState = vi.hoisted(() => ({
  openUrlMock: vi.fn(() => Promise.resolve()),
}))

const changelogState = vi.hoisted(() => ({
  releases: [] as Release[],
  loading: false,
  error: null as string | null,
}))

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: openerState.openUrlMock,
}))

vi.mock("@/hooks/use-changelog", () => ({
  useChangelog: () => changelogState,
}))

import { ChangelogPage } from "@/pages/changelog"

function makeRelease(overrides: Partial<Release> = {}): Release {
  return {
    id: 1,
    tag_name: "v1.2.3",
    name: "Rename branch preview",
    body: "Fresh notes",
    published_at: "2024-01-02T00:00:00Z",
    html_url: "https://github.com/quack79/quackquota/releases/tag/v1.2.3",
    ...overrides,
  }
}

describe("ChangelogPage", () => {
  beforeEach(() => {
    changelogState.releases = []
    changelogState.loading = false
    changelogState.error = null
    openerState.openUrlMock.mockClear()
  })

  it("renders loading state", () => {
    changelogState.loading = true
    render(<ChangelogPage version="1.2.3" onShowAbout={() => {}} />)
    expect(screen.getByRole("status")).toHaveTextContent("Loading release notes…")
  })

  it("renders error state with a hint", () => {
    changelogState.error = "something went wrong"
    render(<ChangelogPage version="1.2.3" onShowAbout={() => {}} />)
    expect(screen.getByText("Couldn't load release notes")).toBeInTheDocument()
    expect(screen.getByText("something went wrong")).toBeInTheDocument()
    expect(
      screen.getByText(
        "Check your connection and try again from the release archive.",
      ),
    ).toBeInTheDocument()
  })

  it("renders empty state when no release is published for the version", () => {
    render(<ChangelogPage version="v1.2.3" onShowAbout={() => {}} />)
    expect(screen.getByText("QuackQuota 1.2.3")).toBeInTheDocument()
    expect(
      screen.getByText("No release notes published for this version yet."),
    ).toBeInTheDocument()
  })

  it("renders release heading, name, formatted published date, and markdown body", async () => {
    changelogState.releases = [
      makeRelease({
        body: "Intro\n\n- Added [docs](https://example.com/docs) and PR #123 by @user",
      }),
    ]
    render(<ChangelogPage version="1.2.3" onShowAbout={() => {}} />)

    expect(screen.getByText("QuackQuota 1.2.3")).toBeInTheDocument()
    expect(
      screen.getByText("Rename branch preview · 2 Jan 2024"),
    ).toBeInTheDocument()
    expect(screen.getByText("What's changed")).toBeInTheDocument()
    expect(screen.getByText("Intro")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "docs" }))
    expect(openerState.openUrlMock).toHaveBeenCalledWith("https://example.com/docs")

    openerState.openUrlMock.mockClear()
    await userEvent.click(screen.getByRole("button", { name: "#123" }))
    expect(openerState.openUrlMock).toHaveBeenCalledWith(
      "https://github.com/quack79/quackquota/pull/123",
    )
  })

  it("falls back to Release notes and omits missing dates", () => {
    changelogState.releases = [
      makeRelease({ name: null, published_at: null, body: "Notes" }),
    ]
    render(<ChangelogPage version="1.2.3" onShowAbout={() => {}} />)
    expect(screen.getByText("Release notes")).toBeInTheDocument()
  })

  it("omits invalid published dates", () => {
    changelogState.releases = [
      makeRelease({ name: "Some release", published_at: "not-a-date" }),
    ]
    render(<ChangelogPage version="1.2.3" onShowAbout={() => {}} />)
    expect(screen.getByText("Some release")).toBeInTheDocument()
  })

  it("shows an empty note when the release body is null", () => {
    changelogState.releases = [makeRelease({ body: null })]
    render(<ChangelogPage version="1.2.3" onShowAbout={() => {}} />)
    expect(screen.getByText("No notes for this release.")).toBeInTheDocument()
  })

  it("calls onShowAbout when About is clicked", async () => {
    const onShowAbout = vi.fn()
    render(<ChangelogPage version="1.2.3" onShowAbout={onShowAbout} />)
    await userEvent.click(screen.getByRole("button", { name: "About" }))
    expect(onShowAbout).toHaveBeenCalledTimes(1)
  })

  it("opens the release archive on GitHub", async () => {
    render(<ChangelogPage version="1.2.3" onShowAbout={() => {}} />)
    await userEvent.click(screen.getByRole("button", { name: "Release archive" }))
    expect(openerState.openUrlMock).toHaveBeenCalledWith(
      "https://github.com/quack79/quackquota/releases",
    )
  })
})
