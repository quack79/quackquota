import { useEffect, useMemo } from "react"
import type { ActiveView } from "@/lib/view-types"
import type { PluginMeta, ProviderAccount } from "@/lib/plugin-types"
import type { PluginSettings } from "@/lib/settings"
import type { PluginState } from "@/hooks/app/types"
import { getDisplayPluginKey } from "@/lib/accounts"

export type DisplayPluginState = {
  meta: PluginMeta
  accountKey?: string
  account?: ProviderAccount
} & PluginState

const EMPTY_ACCOUNTS: ProviderAccount[] = []
const EMPTY_PLUGIN_STATE: PluginState = {
  data: null,
  loading: false,
  error: null,
  lastManualRefreshAt: null,
  lastUpdatedAt: null,
}

const NON_PLUGIN_VIEWS: Record<string, true> = {
  home: true,
  settings: true,
  about: true,
  changelog: true,
  diagnostics: true,
  connection: true,
}

type UseAppPluginViewsArgs = {
  activeView: ActiveView
  setActiveView: (view: ActiveView) => void
  pluginSettings: PluginSettings | null
  pluginsMeta: PluginMeta[]
  pluginStates: Record<string, PluginState>
  accounts?: ProviderAccount[]
}

export function useAppPluginViews({
  activeView,
  setActiveView,
  pluginSettings,
  pluginsMeta,
  pluginStates,
  accounts = EMPTY_ACCOUNTS,
}: UseAppPluginViewsArgs) {
  const displayPlugins = useMemo<DisplayPluginState[]>(() => {
    if (!pluginSettings) return []
    const disabledSet = new Set(pluginSettings.disabled)
    const metaById = new Map(pluginsMeta.map((plugin) => [plugin.id, plugin]))
    const accountsByProvider = new Map<string, ProviderAccount[]>()
    for (const account of accounts) {
      const list = accountsByProvider.get(account.providerId)
      if (list) list.push(account)
      else accountsByProvider.set(account.providerId, [account])
    }

    const rows: DisplayPluginState[] = []
    for (const id of pluginSettings.order) {
      if (disabledSet.has(id)) continue
      const meta = metaById.get(id)
      if (!meta) continue

      const stored = (accountsByProvider.get(id) ?? []).filter(
        (account) => account.kind === "default" || account.enabled !== false
      )
      const ordered = [
        ...stored.filter((account) => account.kind === "default"),
        ...stored.filter((account) => account.kind !== "default"),
      ]
      const effective: ProviderAccount[] =
        ordered.length > 0
          ? ordered
          : [
              {
                id: id,
                providerId: id,
                kind: "default",
                displayLabel: meta.name,
                enabled: true,
              },
            ]

      const providerRows: DisplayPluginState[] = effective.map((account) => {
        const state = pluginStates[account.id] ?? EMPTY_PLUGIN_STATE
        return {
          meta,
          ...state,
          accountKey: account.id,
          account,
        }
      })

      // A saved login can mirror the currently active default (for example a
      // swap tool's active login captured into the vault). Keep one row per
      // identity: hide the default row while an extra account shares its key.
      const extraIdentityKeys = new Set(
        providerRows
          .filter((row) => row.account?.kind !== "default")
          .map(
            (row) =>
              row.data?.accountIdentity?.key ?? row.account?.identity?.key
          )
          .filter((key): key is string => Boolean(key))
      )
      const deduped = providerRows.filter((row) => {
        if (row.account?.kind !== "default") return true
        const defaultKey =
          row.data?.accountIdentity?.key ?? row.account?.identity?.key
        return !defaultKey || !extraIdentityKeys.has(defaultKey)
      })
      rows.push(...deduped)
    }
    return rows
  }, [pluginSettings, pluginStates, pluginsMeta, accounts])

  useEffect(() => {
    if (NON_PLUGIN_VIEWS[activeView] === true) return
    if (!pluginSettings) return
    const isKnownPlugin = pluginsMeta.some((plugin) => plugin.id === activeView)
    const isKnownAccount = accounts.some((account) => account.id === activeView)
    if (!isKnownPlugin && !isKnownAccount) return
    const isStillEnabled = displayPlugins.some(
      (plugin) => getDisplayPluginKey(plugin) === activeView
    )
    if (!isStillEnabled) {
      setActiveView("home")
    }
  }, [activeView, displayPlugins, pluginSettings, pluginsMeta, accounts, setActiveView])

  const selectedPlugin = useMemo(() => {
    if (NON_PLUGIN_VIEWS[activeView] === true) return null
    return (
      displayPlugins.find(
        (plugin) => getDisplayPluginKey(plugin) === activeView
      ) ?? null
    )
  }, [activeView, displayPlugins])

  return {
    displayPlugins,
    selectedPlugin,
  }
}
