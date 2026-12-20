import { create } from "zustand"
import type { PluginMeta, ProviderAccount } from "@/lib/plugin-types"
import type { PluginSettings } from "@/lib/settings"

type AppPluginStore = {
  pluginsMeta: PluginMeta[]
  pluginSettings: PluginSettings | null
  accounts: ProviderAccount[]
  setPluginsMeta: (value: PluginMeta[]) => void
  setPluginSettings: (value: PluginSettings | null) => void
  setAccounts: (value: ProviderAccount[]) => void
  resetState: () => void
}

const initialState = {
  pluginsMeta: [] as PluginMeta[],
  pluginSettings: null as PluginSettings | null,
  accounts: [] as ProviderAccount[],
}

export const useAppPluginStore = create<AppPluginStore>((set) => ({
  ...initialState,
  setPluginsMeta: (value) => set({ pluginsMeta: value }),
  setPluginSettings: (value) => set({ pluginSettings: value }),
  setAccounts: (value) => set({ accounts: value }),
  resetState: () => set(initialState),
}))
