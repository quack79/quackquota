import { useState } from "react"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ProviderAccount } from "@/lib/plugin-types"

const { invokeMock, openMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  openMock: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openMock }))

import { ProviderAccounts } from "@/components/provider-accounts"
import { useAccountActions } from "@/hooks/app/use-account-actions"

let registry: ProviderAccount[] = []
let nextId = 1

function Harness({
  initialAccounts,
  startBatch,
}: {
  initialAccounts?: ProviderAccount[]
  startBatch: ReturnType<typeof vi.fn>
}) {
  const [accounts, setAccounts] = useState<ProviderAccount[]>(
    initialAccounts ?? registry
  )
  const actions = useAccountActions({ setAccounts, startBatch })
  return (
    <ProviderAccounts
      providerId="claude"
      providerName="Claude"
      accounts={accounts.filter((account) => account.providerId === "claude")}
      {...actions}
    />
  )
}

const defaultAccount: ProviderAccount = {
  id: "claude",
  providerId: "claude",
  kind: "default",
  displayLabel: "Current login",
  enabled: true,
}

const workAccount: ProviderAccount = {
  id: "claude:work",
  providerId: "claude",
  kind: "folder",
  displayLabel: "Work",
  label: "Work",
  configDir: "C:\\Users\\me\\.claude-work",
  enabled: true,
}

async function openAccountsPanel() {
  const summary = screen.getByText("Accounts")
  const details = summary.closest("details")
  if (details && !details.open) {
    await userEvent.click(summary)
  }
}

describe("ProviderAccounts", () => {
  beforeEach(() => {
    registry = [defaultAccount, workAccount].map((account) => ({ ...account }))
    nextId = 1
    invokeMock.mockReset()
    openMock.mockReset()
    openMock.mockResolvedValue(null)
    invokeMock.mockImplementation(async (command: string, args: any) => {
      if (command === "list_accounts") return registry.map((account) => ({ ...account }))
      if (command === "add_account") {
        const input = args.input
        const id = `${input.providerId}:new${nextId++}`
        const kind = input.kind
        const fixtureSuffix =
          kind === "fixture"
            ? /-(\d+)$/.exec(String(input.fixture))?.[1]
            : undefined
        const displayLabel =
          input.label ??
          (kind === "fixture"
            ? fixtureSuffix && Number(fixtureSuffix) > 1
              ? `Test account ${fixtureSuffix}`
              : "Test account"
            : kind === "vault"
              ? "Saved login"
              : "Folder account")
        const account: ProviderAccount = {
          id,
          providerId: input.providerId,
          kind,
          displayLabel,
          configDir: input.configDir,
          label: input.label,
          enabled: true,
          fixture: input.fixture,
        }
        registry.push(account)
        return account
      }
      if (command === "update_account") {
        const account = registry.find((item) => item.id === args.id)
        if (!account) throw "not found"
        if (args.label !== null) {
          const trimmed = String(args.label).trim()
          account.label = trimmed || undefined
          if (account.kind !== "default") {
            account.displayLabel = trimmed || "Account"
          }
        }
        if (args.enabled !== null) account.enabled = args.enabled
        return account
      }
      if (command === "remove_account") {
        registry = registry.filter((item) => item.id !== args.id)
        return null
      }
      if (command === "capture_account") {
        const account: ProviderAccount = {
          id: `claude:captured${nextId++}`,
          providerId: args.providerId,
          kind: "vault",
          displayLabel: "Saved login",
          enabled: true,
        }
        registry.push(account)
        return account
      }
      if (command === "discover_accounts") {
        return [
          {
            configDir: "C:\\Users\\me\\.claude-work",
            label: "Work folder",
          },
        ]
      }
      return null
    })
  })

  it("lists the default account and extra accounts with sources", () => {
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    expect(screen.getByText("Accounts").closest("details")).toHaveAttribute("open")
    expect(screen.getAllByText("Current login").length).toBeGreaterThan(0)
    expect(screen.getAllByText("Work").length).toBeGreaterThan(0)
    expect(screen.getByText("Folder: C:\\Users\\me\\.claude-work")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Remove Current login" })).toBeNull()
    expect(screen.getByRole("button", { name: "Remove Work" })).toBeInTheDocument()
    expect(screen.getByRole("checkbox", { name: "Enable Work" })).toBeChecked()
    expect(screen.getByLabelText("Account label for Work")).toHaveValue("Work")
  })

  it("adds a folder account from a typed path and probes the provider", async () => {
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    await userEvent.type(
      screen.getByLabelText("Folder path for Claude"),
      "/typed/.claude"
    )
    await userEvent.click(screen.getByRole("button", { name: "Add folder" }))

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("add_account", {
        input: {
          providerId: "claude",
          kind: "folder",
          configDir: "/typed/.claude",
        },
      })
    )
    await waitFor(() => expect(startBatch).toHaveBeenCalledWith(["claude"]))
    expect(await screen.findByText("Folder account")).toBeInTheDocument()
  })

  it("adds a folder account from the native folder picker", async () => {
    openMock.mockResolvedValue("/picked/.claude-work")
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    await userEvent.click(screen.getByRole("button", { name: "Choose folder…" }))

    await waitFor(() =>
      expect(openMock).toHaveBeenCalledWith({ directory: true, multiple: false })
    )
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("add_account", {
        input: {
          providerId: "claude",
          kind: "folder",
          configDir: "/picked/.claude-work",
        },
      })
    )
  })

  it("saves pasted credentials as a vault account", async () => {
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    const textarea = screen.getByLabelText("Credentials for Claude")
    await userEvent.type(textarea, '{{"token":"abc"}')
    await userEvent.click(screen.getByRole("button", { name: "Save credentials" }))

    expect(textarea).toHaveAttribute("spellcheck", "false")
    expect(textarea).toHaveAttribute("autocomplete", "off")
    expect(textarea).toHaveAttribute("autocorrect", "off")
    expect(textarea).toHaveAttribute("autocapitalize", "off")
    expect(textarea).toHaveAttribute("data-gramm", "false")
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("add_account", {
        input: {
          providerId: "claude",
          kind: "vault",
          credentials: '{"token":"abc"}',
        },
      })
    )
    await waitFor(() => expect(textarea).toHaveValue(""))
    await waitFor(() => expect(startBatch).toHaveBeenCalledWith(["claude"]))
  })

  it("captures the current login and probes the provider", async () => {
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    await userEvent.click(
      screen.getByRole("button", { name: "Save current login" })
    )

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("capture_account", {
        providerId: "claude",
        label: null,
      })
    )
    await waitFor(() => expect(startBatch).toHaveBeenCalledWith(["claude"]))
  })

  it("adds deterministic test accounts with unique fixture ids", async () => {
    registry = [{ ...defaultAccount }]
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)
    await openAccountsPanel()

    await userEvent.click(screen.getByRole("button", { name: "Add test account" }))

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("add_account", {
        input: {
          providerId: "claude",
          kind: "fixture",
          fixture: "claude-test",
        },
      })
    )
    expect((await screen.findAllByText("Test account")).length).toBeGreaterThan(0)

    await userEvent.click(screen.getByRole("button", { name: "Add test account" }))
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("add_account", {
        input: {
          providerId: "claude",
          kind: "fixture",
          fixture: "claude-test-2",
        },
      })
    )
    expect(await screen.findByText("Test account 2")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "Add test account" }))
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("add_account", {
        input: {
          providerId: "claude",
          kind: "fixture",
          fixture: "claude-test-3",
        },
      })
    )
    expect(await screen.findByText("Test account 3")).toBeInTheDocument()
  })

  it("starts collapsed when only the default account exists", async () => {
    registry = [{ ...defaultAccount }]
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    const details = screen.getByText("Accounts").closest("details")
    expect(details).not.toHaveAttribute("open")
    await openAccountsPanel()
    expect(details).toHaveAttribute("open")
  })

  it("renames an account", async () => {
    registry = [defaultAccount, workAccount].map((account) => ({ ...account }))
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    const input = screen.getByLabelText("Account label for Work")
    await userEvent.clear(input)
    await userEvent.type(input, "Team")
    await userEvent.click(
      within(input.closest("li")!).getByRole("button", { name: "Rename" })
    )

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_account", {
        id: "claude:work",
        label: "Team",
        enabled: null,
      })
    )
    expect(await screen.findByText("Team")).toBeInTheDocument()
    expect(startBatch).not.toHaveBeenCalled()
  })

  it("toggles an account and only probes when enabling", async () => {
    registry = [defaultAccount, workAccount].map((account) => ({ ...account }))
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    const checkbox = screen.getByRole("checkbox", { name: "Enable Work" })
    await userEvent.click(checkbox)

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_account", {
        id: "claude:work",
        label: null,
        enabled: false,
      })
    )
    expect(checkbox).not.toBeChecked()
    expect(startBatch).not.toHaveBeenCalled()

    await userEvent.click(checkbox)
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_account", {
        id: "claude:work",
        label: null,
        enabled: true,
      })
    )
    await waitFor(() => expect(startBatch).toHaveBeenCalledWith(["claude"]))
  })

  it("requires confirmation before removing an extra account", async () => {
    registry = [defaultAccount, workAccount].map((account) => ({ ...account }))
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    await userEvent.click(screen.getByRole("button", { name: "Remove Work" }))
    expect(
      invokeMock,
      "first click only opens confirmation"
    ).not.toHaveBeenCalledWith("remove_account", { id: "claude:work" })
    expect(screen.getByText("Remove account?")).toBeInTheDocument()

    await userEvent.click(
      screen.getByRole("button", { name: "Confirm remove Work" })
    )
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("remove_account", {
        id: "claude:work",
      })
    )
    await waitFor(() => expect(screen.queryByText("Work")).toBeNull())
    expect(startBatch).not.toHaveBeenCalled()
  })

  it("cancels a pending removal and labels vault removal", async () => {
    registry = [
      defaultAccount,
      {
        ...workAccount,
        id: "claude:saved",
        kind: "vault",
        displayLabel: "Saved",
        label: "Saved",
        configDir: undefined,
      },
    ].map((account) => ({ ...account }))
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    await userEvent.click(screen.getByRole("button", { name: "Remove Saved" }))
    expect(screen.getByText("Remove saved login?")).toBeInTheDocument()
    await userEvent.click(
      screen.getByRole("button", { name: "Cancel removing Saved" })
    )

    expect(screen.queryByText("Remove saved login?")).toBeNull()
    expect(screen.getByRole("button", { name: "Remove Saved" })).toBeInTheDocument()
    expect(invokeMock).not.toHaveBeenCalledWith("remove_account", {
      id: "claude:saved",
    })
    expect(startBatch).not.toHaveBeenCalled()
  })

  it("shows matching-login hints while keeping the account manageable", () => {
    registry = [
      defaultAccount,
      {
        ...workAccount,
        id: "claude:saved",
        kind: "vault",
        displayLabel: "Saved",
        label: "Saved",
        configDir: undefined,
        matchesDefault: true,
      },
    ].map((account) => ({ ...account }))
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    expect(screen.getByText("Matches current login")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Remove Saved" })).toBeInTheDocument()
    expect(screen.getByRole("checkbox", { name: "Enable Saved" })).toBeInTheDocument()
  })

  it("keeps the Test tag on fixture accounts after renaming", async () => {
    registry = [
      defaultAccount,
      {
        id: "claude:fixture",
        providerId: "claude",
        kind: "fixture",
        displayLabel: "Test account 2",
        enabled: true,
        fixture: "claude-test-2",
      },
    ].map((account) => ({ ...account }))
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    const input = screen.getByLabelText("Account label for Test account 2")
    const row = input.closest("li")!
    expect(within(row).getByText("Test")).toBeInTheDocument()
    await userEvent.clear(input)
    await userEvent.type(input, "Team")
    await userEvent.click(within(row).getByRole("button", { name: "Rename" }))

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("update_account", {
        id: "claude:fixture",
        label: "Team",
        enabled: null,
      })
    )
    const renamedRow = (await screen.findByText("Team")).closest("li")!
    expect(within(renamedRow).getByText("Test")).toBeInTheDocument()
  })

  it("shows discovered folder suggestions and adds one", async () => {
    registry = [{ ...defaultAccount }]
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)
    await openAccountsPanel()

    await userEvent.click(screen.getByRole("button", { name: "Scan for accounts" }))

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("discover_accounts", {
        providerId: "claude",
      })
    )
    expect(await screen.findByText("Work folder")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Add" }))

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("add_account", {
        input: {
          providerId: "claude",
          kind: "folder",
          configDir: "C:\\Users\\me\\.claude-work",
        },
      })
    )
    await waitFor(() => expect(screen.queryByText("Work folder")).toBeNull())
  })

  it("shows errors from account actions", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "list_accounts") return registry
      if (command === "add_account") {
        throw new Error("That folder is already added.")
      }
      return null
    })
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    await userEvent.type(
      screen.getByLabelText("Folder path for Claude"),
      "C:\\work\\.claude"
    )
    await userEvent.click(screen.getByRole("button", { name: "Add folder" }))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That folder is already added."
    )
    expect(startBatch).not.toHaveBeenCalled()
  })

  it("shows plugin validation errors for pasted credentials", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "add_account") {
        throw "Invalid credentials: missing refresh token."
      }
      return null
    })
    const startBatch = vi.fn().mockResolvedValue([])
    render(<Harness startBatch={startBatch} />)

    const textarea = screen.getByLabelText("Credentials for Claude")
    await userEvent.type(textarea, "not json")
    await userEvent.click(screen.getByRole("button", { name: "Save credentials" }))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invalid credentials: missing refresh token."
    )
    expect(textarea).toHaveValue("not json")
    expect(startBatch).not.toHaveBeenCalled()
  })
})
