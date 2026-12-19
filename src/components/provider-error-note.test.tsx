import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"
import type { PluginOutput } from "@/lib/plugin-types"
import { ProviderErrorNote } from "@/components/provider-error-note"

vi.mock("@/hooks/use-dark-mode", () => ({
  useDarkMode: () => true,
}))

function makePlugin(overrides: Partial<DisplayPluginState> & Partial<DisplayPluginState["meta"]> = {}): DisplayPluginState {
  const { meta: metaOverrides, ...rest } = overrides
  return {
    meta: {
      id: "cursor",
      name: "Cursor",
      iconUrl: "/cursor.svg",
      lines: [],
      primaryCandidates: [],
      ...metaOverrides,
    },
    data: null,
    loading: false,
    error: null,
    lastManualRefreshAt: null,
    lastUpdatedAt: null,
    ...rest,
  }
}

const cachedData: PluginOutput = {
  providerId: "codex",
  displayName: "Codex",
  iconUrl: "/codex.svg",
  lines: [],
}

describe("ProviderErrorNote", () => {
  it("renders nothing without an error", () => {
    const { container } = render(
      <ProviderErrorNote plugin={makePlugin({ data: cachedData, loading: true })} />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it("renders sign-in guidance, steps feedback, and retry for login providers", async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const plugin = makePlugin({
      error: "Not logged in: run cursor-agent login",
      meta: {
        id: "cursor",
        name: "Cursor",
        iconUrl: "/cursor.svg",
        lines: [],
        primaryCandidates: [],
        links: [{ label: "Dashboard", url: "https://www.cursor.com/dashboard" }],
      },
    })
    render(<ProviderErrorNote plugin={plugin} onRetry={onRetry} />)

    expect(screen.getByText("Sign-in required")).toBeInTheDocument()
    expect(screen.getByText("Not logged in: run cursor-agent login")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Open Settings" })).toBeNull()
    expect(screen.getByRole("heading", { name: "Connect Cursor" })).toBeInTheDocument()
    expect(
      screen.getByText(
        "QuackQuota couldn't find a current Cursor login. Sign in to Cursor on this PC, then check the connection again."
      )
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "View sign-in steps" }))
    expect(screen.getByRole("status")).toHaveTextContent(
      "Open Cursor → Settings → Sign in. Return here and check the connection. Or use the provider links on this page."
    )

    await user.click(screen.getByRole("button", { name: "Check connection" }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(screen.getByRole("status")).toHaveTextContent("")
  })

  it("omits the provider link hint when no relevant link exists", async () => {
    const user = userEvent.setup()
    const plugin = makePlugin({
      error: "Authentication failed",
      meta: { id: "claude", name: "Claude", iconUrl: "/claude.svg", lines: [], primaryCandidates: [] },
    })
    render(<ProviderErrorNote plugin={plugin} />)

    await user.click(screen.getByRole("button", { name: "View sign-in steps" }))
    expect(screen.getByRole("status")).toHaveTextContent(
      "Open Claude → Settings → Sign in. Return here and check the connection."
    )
    expect(screen.getByRole("status")).not.toHaveTextContent("provider links")
  })

  it("renders the API-key auth variant with Settings guidance", async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const onOpenSettings = vi.fn()
    const plugin = makePlugin({
      error: "API key missing",
      meta: {
        id: "openrouter",
        name: "OpenRouter",
        iconUrl: "/openrouter.svg",
        lines: [],
        primaryCandidates: [],
      },
    })
    render(
      <ProviderErrorNote plugin={plugin} onRetry={onRetry} onOpenSettings={onOpenSettings} />
    )

    expect(screen.getByRole("heading", { name: "Connect OpenRouter" })).toBeInTheDocument()
    expect(screen.getByText("API key missing")).toBeInTheDocument()
    expect(
      screen.getByText(
        "QuackQuota couldn't read a saved OpenRouter API key. Add a key below, or open Settings → Providers to connect."
      )
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "View sign-in steps" }))
    expect(screen.getByRole("status")).toHaveTextContent(
      "Open OpenRouter in Settings, paste an API key saved with account read access, then check the connection again."
    )

    await user.click(screen.getByRole("button", { name: "Open Settings" }))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it("renders stale cached reading with clock time and Retry", async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const plugin = makePlugin({
      meta: {
        id: "codex",
        name: "Codex",
        iconUrl: "/codex.svg",
        lines: [],
        primaryCandidates: [],
      },
      data: cachedData,
      error: "Provider service unavailable",
      lastUpdatedAt: Date.UTC(2026, 0, 1, 10, 25),
    })
    render(
      <ProviderErrorNote plugin={plugin} timeFormatMode="24h" onRetry={onRetry} />
    )

    const heading = screen.getByText(/^Last known reading/)
    expect(heading).toHaveTextContent("Last known reading · 10:25")
    expect(
      screen.getByText("Provider service unavailable Remaining allowance and reset may have changed.")
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Retry" }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it("renders a non-auth failure without data", async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const plugin = makePlugin({
      meta: {
        id: "codex",
        name: "Codex",
        iconUrl: "/codex.svg",
        lines: [],
        primaryCandidates: [],
      },
      error: "Provider service unavailable",
    })
    render(<ProviderErrorNote plugin={plugin} onRetry={onRetry} />)

    expect(screen.getByText("Couldn't update Codex")).toBeInTheDocument()
    expect(screen.getByText("Provider service unavailable")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Retry" }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it("disables Check connection while loading", () => {
    const plugin = makePlugin({ error: "Not logged in", loading: true })
    render(<ProviderErrorNote plugin={plugin} onRetry={vi.fn()} />)

    expect(screen.getByRole("button", { name: "Check connection" })).toBeDisabled()
  })
})
