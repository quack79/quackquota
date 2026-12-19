import { useCallback, useEffect, useRef, useState } from "react"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { getCurrentWindow, PhysicalSize, currentMonitor } from "@tauri-apps/api/window"
import type { ActiveView } from "@/lib/view-types"
import type { DisplayPluginState } from "@/hooks/app/use-app-plugin-views"

// 440 px card + 12 px padding on each side of the panel container.
const PANEL_WIDTH = 464
const MAX_HEIGHT_FALLBACK_PX = 600
const MAX_HEIGHT_FRACTION_OF_MONITOR = 0.8
// Coalesce the burst of move events a drag emits into one re-measure.
const MONITOR_CHANGE_DEBOUNCE_MS = 120
const NON_PROVIDER_VIEWS: Record<string, true> = {
  settings: true,
  about: true,
  changelog: true,
  diagnostics: true,
  connection: true,
}

type UsePanelArgs = {
  activeView: ActiveView
  setActiveView: (view: ActiveView) => void
  displayPlugins: DisplayPluginState[]
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false

  if (target.isContentEditable) return true
  if (target.closest("input, textarea, select, [contenteditable], [role='textbox']")) {
    return true
  }

  return false
}

export function usePanel({
  activeView,
  setActiveView,
  displayPlugins,
}: UsePanelArgs) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [maxPanelHeightPx, setMaxPanelHeightPx] = useState<number | null>(null)
  const maxPanelHeightPxRef = useRef<number | null>(null)
  const focusContainer = useCallback(() => {
    window.requestAnimationFrame(() => {
      containerRef.current?.focus({ preventScroll: true })
    })
  }, [])

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        focusContainer()
      }
    }

    window.addEventListener("focus", focusContainer)
    document.addEventListener("visibilitychange", handleVisibilityChange)

    return () => {
      window.removeEventListener("focus", focusContainer)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [focusContainer])

  useEffect(() => {
    if (!isTauri()) return
    invoke("init_panel").catch(console.error)
  }, [])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      if (isEditableTarget(e.target)) return

      if (activeView !== "home") {
        e.preventDefault()
        setActiveView("home")
        focusContainer()
        return
      }
      if (isTauri()) {
        void Promise.resolve(invoke("hide_panel")).catch(console.error)
      }
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [activeView, focusContainer, setActiveView])

  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    const unlisteners: (() => void)[] = []

    async function setup() {
      const u1 = await listen<string>("tray:navigate", (event) => {
        setActiveView(event.payload as ActiveView)
        focusContainer()
      })
      if (cancelled) {
        u1()
        return
      }
      unlisteners.push(u1)

      const u2 = await listen("tray:show-about", () => {
        setActiveView("about")
        focusContainer()
      })
      if (cancelled) {
        u2()
        return
      }
      unlisteners.push(u2)
    }

    void setup()

    return () => {
      cancelled = true
      for (const fn of unlisteners) fn()
    }
  }, [focusContainer, setActiveView])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      // Primary modifier is Cmd (Meta) on macOS but Ctrl on Windows/Linux —
      // Win+Arrow is reserved by Windows for window snapping, so never use Meta there.
      const onWindows =
        typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent)
      const primaryPressed = onWindows ? event.ctrlKey : event.metaKey
      const conflictModifier = onWindows ? event.metaKey : event.ctrlKey
      if (!primaryPressed || conflictModifier || event.altKey || event.shiftKey) return
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
      if (isEditableTarget(event.target)) return

      const views: ActiveView[] = ["home", ...displayPlugins.map((plugin) => plugin.meta.id)]

      let nextView: ActiveView
      if (NON_PROVIDER_VIEWS[activeView] === true || !views.includes(activeView)) {
        nextView = event.key === "ArrowUp" ? views[views.length - 1] : views[0]
      } else {
        const currentIndex = views.indexOf(activeView)
        const offset = event.key === "ArrowUp" ? -1 : 1
        nextView = views[(currentIndex + offset + views.length) % views.length]
      }

      if (nextView === activeView) return

      event.preventDefault()
      setActiveView(nextView)
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [activeView, displayPlugins, setActiveView])

  useEffect(() => {
    if (!isTauri()) return
    const container = containerRef.current
    if (!container) return

    const resizeWindow = async () => {
      const factor = window.devicePixelRatio
      const width = Math.ceil(PANEL_WIDTH * factor)
      const desiredHeightLogical = Math.max(1, container.scrollHeight)

      let maxHeightPhysical: number | null = null
      let maxHeightLogical: number | null = null

      try {
        const monitor = await currentMonitor()
        if (monitor) {
          // Size against the work area (screen minus taskbar), not the full
          // monitor, so the panel always fits above/beside the taskbar.
          const usableHeight = monitor.workArea?.size?.height || monitor.size.height
          maxHeightPhysical = Math.floor(usableHeight * MAX_HEIGHT_FRACTION_OF_MONITOR)
          maxHeightLogical = Math.floor(maxHeightPhysical / factor)
        }
      } catch {
        // fall through to fallback
      }

      if (maxHeightLogical === null) {
        const screenAvailHeight = Number(window.screen?.availHeight) || MAX_HEIGHT_FALLBACK_PX
        maxHeightLogical = Math.floor(screenAvailHeight * MAX_HEIGHT_FRACTION_OF_MONITOR)
        maxHeightPhysical = Math.floor(maxHeightLogical * factor)
      }

      if (maxPanelHeightPxRef.current !== maxHeightLogical) {
        maxPanelHeightPxRef.current = maxHeightLogical
        setMaxPanelHeightPx(maxHeightLogical)
      }

      const desiredHeightPhysical = Math.ceil(desiredHeightLogical * factor)
      const height = Math.ceil(Math.min(desiredHeightPhysical, maxHeightPhysical!))

      try {
        const currentWindow = getCurrentWindow()
        await currentWindow.setSize(new PhysicalSize(width, height))
      } catch (e) {
        console.error("Failed to resize window:", e)
      }
    }

    resizeWindow()

    const observer = new ResizeObserver(() => {
      resizeWindow()
    })
    observer.observe(container)

    // Moving between monitors changes both the work area and the scale factor;
    // re-measure so a panel sized for a larger monitor fits the smaller one.
    const appWindow = getCurrentWindow()
    let disposed = false
    let moveTimer: ReturnType<typeof setTimeout> | null = null
    const unlisteners: Array<() => void> = []
    const scheduleResize = () => {
      if (moveTimer != null) clearTimeout(moveTimer)
      moveTimer = setTimeout(() => {
        moveTimer = null
        void resizeWindow()
      }, MONITOR_CHANGE_DEBOUNCE_MS)
    }
    const subscribe = (pending: Promise<() => void>) => {
      void pending
        .then((unlisten) => {
          if (disposed) unlisten()
          else unlisteners.push(unlisten)
        })
        .catch(() => {})
    }
    subscribe(appWindow.onMoved(scheduleResize))
    subscribe(appWindow.onScaleChanged(scheduleResize))

    return () => {
      disposed = true
      if (moveTimer != null) clearTimeout(moveTimer)
      for (const unlisten of unlisteners) unlisten()
      observer.disconnect()
    }
  }, [activeView, displayPlugins])

  return {
    containerRef,
    maxPanelHeightPx,
  }
}
