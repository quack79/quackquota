import { useCallback } from "react"
import type { MutableRefObject } from "react"
import { getRefreshEligibility } from "@/lib/refresh-eligibility"
import { getEnabledPluginIds, type PluginSettings } from "@/lib/settings"
import type { PluginState } from "@/hooks/app/types"

type UseProbeRefreshActionsArgs = {
  pluginSettings: PluginSettings | null
  pluginStatesRef: MutableRefObject<Record<string, PluginState>>
  manualRefreshIdsRef: MutableRefObject<Set<string>>
  resetAutoUpdateSchedule: () => void
  setLoadingForPlugins: (ids: string[], clearData?: boolean) => void
  setErrorForPlugins: (ids: string[], error: string) => void
  startBatch: (
    pluginIds?: string[],
    accountIds?: string[]
  ) => Promise<string[] | undefined>
}

export function useProbeRefreshActions({
  pluginSettings,
  pluginStatesRef,
  manualRefreshIdsRef,
  resetAutoUpdateSchedule,
  setLoadingForPlugins,
  setErrorForPlugins,
  startBatch,
}: UseProbeRefreshActionsArgs) {
  const startManualRefresh = useCallback(
    (
      ids: string[],
      errorMessage: string,
      credentialsChanged = false,
      asAccounts = false
    ) => {
      for (const id of ids) {
        manualRefreshIdsRef.current.add(id)
      }

      if (credentialsChanged) setLoadingForPlugins(ids, true)
      else setLoadingForPlugins(ids)
      const batch = asAccounts ? startBatch(undefined, ids) : startBatch(ids)
      batch.catch((error) => {
        for (const id of ids) {
          manualRefreshIdsRef.current.delete(id)
        }
        console.error(errorMessage, error)
        setErrorForPlugins(ids, "Failed to start probe")
      })
    },
    [manualRefreshIdsRef, setLoadingForPlugins, setErrorForPlugins, startBatch]
  )

  const handleRetryPlugin = useCallback(
    (id: string, credentialsChanged = false) => {
      const currentState = pluginStatesRef.current[id]
      const eligibility = getRefreshEligibility({
        loading: currentState?.loading,
        inFlight: manualRefreshIdsRef.current.has(id),
        lastManualRefreshAt: currentState?.lastManualRefreshAt,
        now: Date.now(),
        ignoreCooldown: credentialsChanged,
      })
      if (!eligibility.eligible) return

      resetAutoUpdateSchedule()
      startManualRefresh([id], "Failed to retry plugin:", credentialsChanged, true)
    },
    [manualRefreshIdsRef, pluginStatesRef, resetAutoUpdateSchedule, startManualRefresh]
  )

  const handleRefreshAll = useCallback(() => {
    if (!pluginSettings) return
    const enabledIds = getEnabledPluginIds(pluginSettings)
    if (enabledIds.length === 0) return

    const now = Date.now()
    const eligibleIds = enabledIds.filter((id) => {
      const currentState = pluginStatesRef.current[id]
      return getRefreshEligibility({
        loading: currentState?.loading,
        inFlight: manualRefreshIdsRef.current.has(id),
        lastManualRefreshAt: currentState?.lastManualRefreshAt,
        now,
      }).eligible
    })
    if (eligibleIds.length === 0) return

    resetAutoUpdateSchedule()
    startManualRefresh(eligibleIds, "Failed to start refresh batch:")
  }, [pluginSettings, pluginStatesRef, manualRefreshIdsRef, resetAutoUpdateSchedule, startManualRefresh])

  return {
    handleRetryPlugin,
    handleRefreshAll,
  }
}
