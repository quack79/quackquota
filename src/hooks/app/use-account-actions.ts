import { useCallback, useMemo } from "react"
import { invoke } from "@tauri-apps/api/core"
import type {
  AddAccountInput,
  DiscoveredAccount,
  ProviderAccount,
} from "@/lib/plugin-types"

export type AccountUpdatePatch = {
  label?: string | null
  enabled?: boolean
}

type UseAccountActionsArgs = {
  setAccounts: (accounts: ProviderAccount[]) => void
  startBatch: (pluginIds?: string[], accountIds?: string[]) => Promise<string[] | undefined>
}

function toAccountList(value: unknown): ProviderAccount[] {
  return Array.isArray(value) ? (value as ProviderAccount[]) : []
}

export function useAccountActions({
  setAccounts,
  startBatch,
}: UseAccountActionsArgs) {
  const refreshAccounts = useCallback(async () => {
    const accountList = await invoke<ProviderAccount[]>("list_accounts")
    const safeList = toAccountList(accountList)
    setAccounts(safeList)
    return safeList
  }, [setAccounts])

  const probeProvider = useCallback(
    (providerId: string) => {
      startBatch([providerId]).catch((error) => {
        console.error("Failed to start probe for account:", error)
      })
    },
    [startBatch]
  )

  const onAddAccount = useCallback(
    async (input: AddAccountInput) => {
      const account = await invoke<ProviderAccount>("add_account", { input })
      await refreshAccounts()
      probeProvider(account?.providerId ?? input.providerId)
      return account
    },
    [probeProvider, refreshAccounts]
  )

  const onCaptureAccount = useCallback(
    async (providerId: string, label?: string | null) => {
      const account = await invoke<ProviderAccount>("capture_account", {
        providerId,
        label: label ?? null,
      })
      await refreshAccounts()
      probeProvider(account?.providerId ?? providerId)
      return account
    },
    [probeProvider, refreshAccounts]
  )

  const onUpdateAccount = useCallback(
    async (id: string, patch: AccountUpdatePatch) => {
      const account = await invoke<ProviderAccount>("update_account", {
        id,
        label: patch.label !== undefined ? patch.label : null,
        enabled: patch.enabled !== undefined ? patch.enabled : null,
      })
      await refreshAccounts()
      if (patch.enabled === true) {
        probeProvider(account?.providerId ?? id.split(":")[0] ?? id)
      }
      return account
    },
    [probeProvider, refreshAccounts]
  )

  const onRemoveAccount = useCallback(
    async (id: string) => {
      await invoke<void>("remove_account", { id })
      await refreshAccounts()
    },
    [refreshAccounts]
  )

  const onDiscoverAccounts = useCallback(async (providerId: string) => {
    const discovered = await invoke<DiscoveredAccount[]>("discover_accounts", {
      providerId,
    })
    return Array.isArray(discovered) ? discovered : []
  }, [])

  return useMemo(
    () => ({
      onAddAccount,
      onCaptureAccount,
      onUpdateAccount,
      onRemoveAccount,
      onDiscoverAccounts,
    }),
    [
      onAddAccount,
      onCaptureAccount,
      onUpdateAccount,
      onRemoveAccount,
      onDiscoverAccounts,
    ]
  )
}
