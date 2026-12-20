import { create } from "zustand"
import type { ActiveView, OverviewSort } from "@/lib/view-types"

type AppUiStore = {
  activeView: ActiveView
  overviewSort: OverviewSort
  setActiveView: (view: ActiveView) => void
  setOverviewSort: (sort: OverviewSort) => void
  resetState: () => void
}

const initialState = {
  activeView: "home" as ActiveView,
  overviewSort: "manual" as OverviewSort,
}

export const useAppUiStore = create<AppUiStore>((set) => ({
  ...initialState,
  setActiveView: (view) => set({ activeView: view }),
  setOverviewSort: (sort) => set({ overviewSort: sort }),
  resetState: () => set(initialState),
}))
