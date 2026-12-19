import { useEffect, useMemo } from "react"
import type { ActiveView } from "@/lib/view-types"
import type { PluginMeta } from "@/lib/plugin-types"
import type { PluginSettings } from "@/lib/settings"
import type { PluginState } from "@/hooks/app/types"

export type DisplayPluginState = { meta: PluginMeta } & PluginState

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
}

export function useAppPluginViews({
  activeView,
  setActiveView,
  pluginSettings,
  pluginsMeta,
  pluginStates,
}: UseAppPluginViewsArgs) {
  const displayPlugins = useMemo<DisplayPluginState[]>(() => {
    if (!pluginSettings) return []
    const disabledSet = new Set(pluginSettings.disabled)
    const metaById = new Map(pluginsMeta.map((plugin) => [plugin.id, plugin]))

    return pluginSettings.order
      .filter((id) => !disabledSet.has(id))
      .map((id) => {
        const meta = metaById.get(id)
        if (!meta) return null
        const state =
          pluginStates[id] ?? { data: null, loading: false, error: null, lastManualRefreshAt: null, lastUpdatedAt: null }
        return { meta, ...state }
      })
      .filter((plugin): plugin is DisplayPluginState => Boolean(plugin))
  }, [pluginSettings, pluginStates, pluginsMeta])

  useEffect(() => {
    if (NON_PLUGIN_VIEWS[activeView] === true) return
    if (!pluginSettings) return
    const isKnownPlugin = pluginsMeta.some((plugin) => plugin.id === activeView)
    if (!isKnownPlugin) return
    const isStillEnabled = displayPlugins.some((plugin) => plugin.meta.id === activeView)
    if (!isStillEnabled) {
      setActiveView("home")
    }
  }, [activeView, displayPlugins, pluginSettings, pluginsMeta, setActiveView])

  const selectedPlugin = useMemo(() => {
    if (NON_PLUGIN_VIEWS[activeView] === true) return null
    return displayPlugins.find((plugin) => plugin.meta.id === activeView) ?? null
  }, [activeView, displayPlugins])

  return {
    displayPlugins,
    selectedPlugin,
  }
}
