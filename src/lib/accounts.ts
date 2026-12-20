import type { ProviderAccount } from "@/lib/plugin-types"

type PluginAccountLike = {
  meta: { id: string; name: string }
  accountKey?: string
  account?: ProviderAccount
  data?: { accountId?: string; accountLabel?: string } | null
}

export function getDisplayPluginKey(plugin: {
  accountKey?: string
  meta: { id: string }
}): string {
  return plugin.accountKey ?? plugin.meta.id
}

export function getRowAccountLabel(plugin: PluginAccountLike): string {
  return plugin.data?.accountLabel ?? plugin.account?.displayLabel ?? plugin.meta.name
}

export function formatAccountSource(account: ProviderAccount): string {
  switch (account.kind) {
    case "default":
      return "Current login"
    case "folder":
      return account.configDir ? `Folder: ${account.configDir}` : "Folder"
    case "vault":
      return "Saved login"
    case "fixture":
      return "Test account"
  }
}

export function isExtraAccount(
  accountOrPlugin: ProviderAccount | PluginAccountLike
): boolean {
  if ("meta" in accountOrPlugin) {
    if (accountOrPlugin.account) return accountOrPlugin.account.kind !== "default"
    return (
      accountOrPlugin.accountKey != null &&
      accountOrPlugin.accountKey !== accountOrPlugin.meta.id
    )
  }
  return accountOrPlugin.kind !== "default"
}

export function isFixtureAccount(
  accountOrPlugin: ProviderAccount | PluginAccountLike
): boolean {
  if ("meta" in accountOrPlugin) {
    return accountOrPlugin.account?.kind === "fixture"
  }
  return accountOrPlugin.kind === "fixture"
}
