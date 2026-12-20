import { useEffect, useState } from "react"
import { open } from "@tauri-apps/plugin-dialog"
import { QqButton } from "@/components/qq/qq-button"
import { QqCheckbox, QqInput } from "@/components/qq/qq-controls"
import { formatAccountSource, isFixtureAccount } from "@/lib/accounts"
import type {
  AddAccountInput,
  DiscoveredAccount,
  ProviderAccount,
} from "@/lib/plugin-types"

export type AccountUpdatePatch = {
  label?: string | null
  enabled?: boolean
}

export type ProviderAccountsProps = {
  providerId: string
  providerName: string
  accounts: ProviderAccount[]
  onAddAccount?: (input: AddAccountInput) => Promise<unknown>
  onUpdateAccount?: (id: string, patch: AccountUpdatePatch) => Promise<unknown>
  onRemoveAccount?: (id: string) => Promise<unknown>
  onCaptureAccount?: (providerId: string) => Promise<unknown>
  onDiscoverAccounts?: (providerId: string) => Promise<DiscoveredAccount[]>
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function nextFixtureId(providerId: string, accounts: ProviderAccount[]): string {
  const used = new Set(
    accounts
      .filter((account) => account.kind === "fixture" && account.fixture)
      .map((account) => account.fixture!)
  )
  const base = `${providerId}-test`
  if (!used.has(base)) return base
  let suffix = 2
  while (used.has(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}

function AccountRow({
  account,
  onUpdateAccount,
  onRemoveAccount,
  run,
}: {
  account: ProviderAccount
  onUpdateAccount?: (id: string, patch: AccountUpdatePatch) => Promise<unknown>
  onRemoveAccount?: (id: string) => Promise<unknown>
  run: (task: () => Promise<unknown>) => void
}) {
  const [labelDraft, setLabelDraft] = useState(account.label ?? "")
  const [confirmingRemove, setConfirmingRemove] = useState(false)

  useEffect(() => {
    setLabelDraft(account.label ?? "")
  }, [account.label])

  const isDefault = account.kind === "default"
  const isFixture = isFixtureAccount(account)

  return (
    <li className="rounded-[7px] border border-qq-line bg-qq-base px-2 py-1.5">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <div className="truncate text-[12px] font-[640] leading-[1.3]">
              {account.displayLabel}
            </div>
            {isFixture ? (
              <span className="shrink-0 rounded-[4px] bg-qq-surface px-1 py-0.5 text-[9px] font-[650] text-qq-muted">
                Test
              </span>
            ) : null}
          </div>
          <div className="truncate text-[11px] leading-[1.3] text-qq-muted">
            {formatAccountSource(account)}
          </div>
          {account.matchesDefault ? (
            <div className="truncate text-[11px] leading-[1.3] text-qq-muted">
              Matches current login
            </div>
          ) : null}
        </div>
        {isDefault ? (
          <span className="shrink-0 rounded-[5px] bg-qq-surface px-1.5 py-0.5 text-[10px] font-[640] text-qq-muted">
            Default
          </span>
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            <QqCheckbox
              aria-label={`Enable ${account.displayLabel}`}
              checked={account.enabled}
              disabled={!onUpdateAccount}
              onChange={(event) => {
                if (!onUpdateAccount) return
                const enabled = event.target.checked
                run(() => onUpdateAccount(account.id, { enabled }))
              }}
            />
            {!confirmingRemove ? (
              <QqButton
                variant="dim"
                className="min-h-7 px-1.5 text-[11px]"
                aria-label={`Remove ${account.displayLabel}`}
                disabled={!onRemoveAccount}
                onClick={() => {
                  if (!onRemoveAccount) return
                  setConfirmingRemove(true)
                }}
              >
                Remove
              </QqButton>
            ) : null}
          </div>
        )}
      </div>
      {confirmingRemove ? (
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 rounded-[6px] bg-qq-base px-2 py-1 text-[11px]">
          <span>
            {account.kind === "vault" ? "Remove saved login?" : "Remove account?"}
          </span>
          <div className="flex items-center gap-1">
            <QqButton
              variant="secondary"
              className="min-h-7 px-1.5 text-[11px]"
              aria-label={`Confirm remove ${account.displayLabel}`}
              disabled={!onRemoveAccount}
              onClick={() => {
                if (!onRemoveAccount) return
                setConfirmingRemove(false)
                run(() => onRemoveAccount(account.id))
              }}
            >
              Remove
            </QqButton>
            <QqButton
              variant="dim"
              className="min-h-7 px-1.5 text-[11px]"
              aria-label={`Cancel removing ${account.displayLabel}`}
              onClick={() => setConfirmingRemove(false)}
            >
              Cancel
            </QqButton>
          </div>
        </div>
      ) : null}
      {!isDefault ? (
        <div className="mt-1.5 flex min-w-0 items-center gap-1">
          <QqInput
            aria-label={`Account label for ${account.displayLabel}`}
            placeholder="Account label"
            className="min-h-7 py-0.5 text-[12px]"
            value={labelDraft}
            onChange={(event) => setLabelDraft(event.target.value)}
          />
          <QqButton
            variant="secondary"
            className="min-h-7 px-1.5 text-[11px]"
            disabled={!onUpdateAccount}
            onClick={() => {
              if (!onUpdateAccount) return
              const label = labelDraft.trim()
              run(() => onUpdateAccount(account.id, { label }))
            }}
          >
            Rename
          </QqButton>
        </div>
      ) : null}
    </li>
  )
}

export function ProviderAccounts({
  providerId,
  providerName,
  accounts,
  onAddAccount,
  onUpdateAccount,
  onRemoveAccount,
  onCaptureAccount,
  onDiscoverAccounts,
}: ProviderAccountsProps) {
  const [expanded, setExpanded] = useState(() =>
    accounts.some((account) => account.kind !== "default")
  )
  const [error, setError] = useState<string | null>(null)
  const [folderPath, setFolderPath] = useState("")
  const [credentialsText, setCredentialsText] = useState("")
  const [discovered, setDiscovered] = useState<DiscoveredAccount[] | null>(null)

  const defaultAccount: ProviderAccount =
    accounts.find((account) => account.kind === "default") ?? {
      id: providerId,
      providerId,
      kind: "default",
      displayLabel: "Current login",
      enabled: true,
    }
  const extraAccounts = accounts.filter((account) => account.kind !== "default")

  async function run(task: () => Promise<unknown>) {
    setError(null)
    try {
      await task()
    } catch (failure) {
      setError(errorText(failure))
    }
  }

  function runRow(task: () => Promise<unknown>) {
    void run(task)
  }

  function addFolder(configDir: string) {
    const trimmed = configDir.trim()
    if (!trimmed) {
      setError("Enter a folder path.")
      return
    }
    if (!onAddAccount) {
      setError("Accounts are not available.")
      return
    }
    return run(async () => {
      await onAddAccount({ providerId, kind: "folder", configDir: trimmed })
      setFolderPath("")
      setDiscovered((current) =>
        current ? current.filter((item) => item.configDir !== trimmed) : current
      )
    })
  }

  async function chooseFolder() {
    await run(async () => {
      const picked = await open({ directory: true, multiple: false })
      const selected = Array.isArray(picked) ? picked[0] : picked
      if (typeof selected !== "string" || !selected.trim()) return
      if (!onAddAccount) throw new Error("Accounts are not available.")
      await onAddAccount({
        providerId,
        kind: "folder",
        configDir: selected.trim(),
      })
    })
  }

  function saveCurrentLogin() {
    if (!onCaptureAccount) {
      setError("Accounts are not available.")
      return
    }
    return run(async () => {
      await onCaptureAccount(providerId)
    })
  }

  function saveCredentials() {
    if (!onAddAccount) {
      setError("Accounts are not available.")
      return
    }
    if (!credentialsText.trim()) {
      setError("Paste account credentials first.")
      return
    }
    return run(async () => {
      await onAddAccount({
        providerId,
        kind: "vault",
        credentials: credentialsText,
      })
      setCredentialsText("")
    })
  }

  function addTestAccount() {
    if (!onAddAccount) {
      setError("Accounts are not available.")
      return
    }
    const fixture = nextFixtureId(providerId, accounts)
    return run(async () => {
      await onAddAccount({ providerId, kind: "fixture", fixture })
    })
  }

  function scanAccounts() {
    if (!onDiscoverAccounts) {
      setError("Account discovery is not available.")
      return
    }
    return run(async () => {
      const found = await onDiscoverAccounts(providerId)
      setDiscovered(Array.isArray(found) ? found : [])
    })
  }

  return (
    <details
      className="pb-2"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer select-none py-1 text-[11px] text-qq-muted hover:text-qq-ink">
        Accounts
      </summary>
      <div
        role="group"
        aria-label={`${providerName} accounts`}
        className="mt-1 grid gap-2 rounded-[8px] border border-qq-line bg-qq-surface p-2 text-[12px]"
      >
        <p className="text-[11px] leading-[1.35] text-qq-muted">
          Using a switcher tool? Switch to the other login there, then click
          Save current login to keep it as an account.
        </p>

        <ul className="grid gap-1.5" aria-label={`${providerName} account list`}>
          <AccountRow
            account={defaultAccount}
            onUpdateAccount={onUpdateAccount}
            onRemoveAccount={onRemoveAccount}
            run={runRow}
          />
          {extraAccounts.map((account) => (
            <AccountRow
              key={account.id}
              account={account}
              onUpdateAccount={onUpdateAccount}
              onRemoveAccount={onRemoveAccount}
              run={runRow}
            />
          ))}
        </ul>

        {error ? (
          <p role="alert" className="text-[11px] text-qq-critical">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-1">
          <QqButton
            variant="secondary"
            className="min-h-7 px-2 py-0.5 text-[12px]"
            disabled={!onCaptureAccount}
            onClick={() => void saveCurrentLogin()}
          >
            Save current login
          </QqButton>
          <QqButton
            variant="secondary"
            className="min-h-7 px-2 py-0.5 text-[12px]"
            disabled={!onAddAccount}
            onClick={() => void addTestAccount()}
          >
            Add test account
          </QqButton>
          <QqButton
            variant="dim"
            className="min-h-7 px-2 py-0.5 text-[12px]"
            disabled={!onDiscoverAccounts}
            onClick={() => void scanAccounts()}
          >
            Scan for accounts
          </QqButton>
        </div>

        <div className="grid gap-1">
          <div className="flex items-center gap-1">
            <QqInput
              aria-label={`Folder path for ${providerName}`}
              placeholder="Folder path"
              className="min-h-7 py-0.5 text-[12px]"
              value={folderPath}
              onChange={(event) => setFolderPath(event.target.value)}
            />
            <QqButton
              variant="secondary"
              className="min-h-7 px-2 py-0.5 text-[12px]"
              disabled={!onAddAccount}
              onClick={() => void addFolder(folderPath)}
            >
              Add folder
            </QqButton>
            <QqButton
              variant="dim"
              className="min-h-7 px-2 py-0.5 text-[12px]"
              disabled={!onAddAccount}
              onClick={() => void chooseFolder()}
            >
              Choose folder…
            </QqButton>
          </div>
        </div>

        {discovered !== null ? (
          discovered.length > 0 ? (
            <ul
              aria-label={`Discovered ${providerName} accounts`}
              className="grid gap-1"
            >
              {discovered.map((candidate) => (
                <li
                  key={candidate.configDir}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-[6px] border border-qq-line bg-qq-base px-2 py-1"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] font-[640]">
                      {candidate.label ?? candidate.configDir}
                    </span>
                    {candidate.label ? (
                      <span className="block truncate text-[11px] text-qq-muted">
                        {candidate.configDir}
                      </span>
                    ) : null}
                  </span>
                  <QqButton
                    variant="secondary"
                    className="min-h-7 px-2 py-0.5 text-[12px]"
                    disabled={!onAddAccount}
                    onClick={() => void addFolder(candidate.configDir)}
                  >
                    Add
                  </QqButton>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-qq-muted">No other accounts found.</p>
          )
        ) : null}

        <div className="grid gap-1">
          <textarea
            aria-label={`Credentials for ${providerName}`}
            placeholder="Paste account credentials"
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            data-gramm="false"
            className="min-h-[54px] w-full resize-y rounded-[6px] border border-qq-line bg-qq-base px-2 py-1 text-[12px] text-qq-ink placeholder:text-qq-muted"
            value={credentialsText}
            onChange={(event) => setCredentialsText(event.target.value)}
          />
          <div className="flex justify-end">
            <QqButton
              variant="secondary"
              className="min-h-7 px-2 py-0.5 text-[12px]"
              disabled={!onAddAccount}
              onClick={() => void saveCredentials()}
            >
              Save credentials
            </QqButton>
          </div>
        </div>
      </div>
    </details>
  )
}
