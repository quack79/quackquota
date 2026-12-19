export type ActiveView =
  | "home"
  | "settings"
  | "about"
  | "changelog"
  | "diagnostics"
  | "connection"
  | (string & {})

export type OverviewSort = "manual" | "attention" | "weekly"

export type PluginContextAction = "reload" | "remove"

export interface NavPlugin {
  id: string
  name: string
  iconUrl: string
  brandColor?: string
}
