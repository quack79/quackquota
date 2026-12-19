import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const {
  currentMonitorMock,
  getCurrentWindowMock,
  invokeMock,
  isTauriMock,
  listenMock,
} = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(),
  listenMock: vi.fn(),
  getCurrentWindowMock: vi.fn(),
  currentMonitorMock: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: listenMock,
}))

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: getCurrentWindowMock,
  currentMonitor: currentMonitorMock,
  PhysicalSize: class PhysicalSize {
    width: number
    height: number

    constructor(width: number, height: number) {
      this.width = width
      this.height = height
    }
  },
}))

import { usePanel } from "@/hooks/app/use-panel"

const displayPlugins = [
  { meta: { id: "a" } },
  { meta: { id: "b" } },
] as never[]

function renderPanel(overrides: Partial<Parameters<typeof usePanel>[0]> = {}) {
  return renderHook((current) => usePanel(current), {
    initialProps: {
      activeView: "home",
      setActiveView: vi.fn(),
      displayPlugins: [],
      ...overrides,
    },
  })
}

describe("usePanel", () => {
  beforeEach(() => {
    invokeMock.mockReset()
    isTauriMock.mockReset()
    listenMock.mockReset()
    getCurrentWindowMock.mockReset()
    currentMonitorMock.mockReset()

    isTauriMock.mockReturnValue(true)
    invokeMock.mockResolvedValue(undefined)
    listenMock.mockResolvedValue(vi.fn())
    currentMonitorMock.mockResolvedValue(null)
    getCurrentWindowMock.mockReturnValue({
      setSize: vi.fn().mockResolvedValue(undefined),
      onMoved: vi.fn().mockResolvedValue(vi.fn()),
      onScaleChanged: vi.fn().mockResolvedValue(vi.fn()),
    })
  })

  it("re-measures the height cap after moving to a smaller monitor at 464px logical width", async () => {
    const setSizeMock = vi.fn().mockResolvedValue(undefined)
    const movedHandlers: Array<() => void> = []
    getCurrentWindowMock.mockReturnValue({
      setSize: setSizeMock,
      onMoved: vi.fn(async (handler: () => void) => {
        movedHandlers.push(handler)
        return vi.fn()
      }),
      onScaleChanged: vi.fn().mockResolvedValue(vi.fn()),
    })
    const originalScrollHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight"
    )
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 5000,
    })
    currentMonitorMock.mockResolvedValue({
      size: { height: 1000 },
      workArea: { position: { x: 0, y: 0 }, size: { width: 1920, height: 800 } },
    })

    try {
      const props = {
        activeView: "home" as const,
        setActiveView: vi.fn(),
        displayPlugins: [],
      }
      const hook = renderHook((current) => usePanel(current), { initialProps: props })
      // The resize effect needs a mounted container; attach one and rerun it.
      act(() => {
        hook.result.current.containerRef.current = document.createElement("div")
      })
      hook.rerender({ ...props, displayPlugins: [] })

      await waitFor(() => expect(setSizeMock).toHaveBeenCalled())
      expect(setSizeMock.mock.lastCall?.[0]).toMatchObject({ width: 464, height: 640 })

      setSizeMock.mockClear()
      currentMonitorMock.mockResolvedValue({
        size: { height: 1000 },
        workArea: { position: { x: 0, y: 0 }, size: { width: 1920, height: 400 } },
      })
      act(() => {
        for (const handler of movedHandlers) handler()
      })

      await waitFor(() => expect(setSizeMock).toHaveBeenCalled())
      expect(setSizeMock.mock.lastCall?.[0]).toMatchObject({ width: 464, height: 320 })
    } finally {
      if (originalScrollHeight) {
        Object.defineProperty(HTMLElement.prototype, "scrollHeight", originalScrollHeight)
      } else {
        delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight
      }
    }
  })

  it("navigates to about on the tray show-about event", async () => {
    const setActiveView = vi.fn()
    const callbacks = new Map<string, (event: { payload: unknown }) => void>()

    listenMock.mockImplementation(async (event: string, callback: (event: { payload: unknown }) => void) => {
      callbacks.set(event, callback)
      return vi.fn()
    })

    renderPanel({ setActiveView })

    await waitFor(() => {
      expect(listenMock).toHaveBeenCalledTimes(2)
    })

    act(() => {
      callbacks.get("tray:show-about")?.({ payload: null })
    })

    expect(setActiveView).toHaveBeenCalledWith("about")
  })

  it("cleans first listener if hook unmounts before setup resolves", async () => {
    const unlistenNavigate = vi.fn()
    let resolveNavigate: ((value: () => void) => void) | null = null

    listenMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNavigate = resolve
          })
      )
      .mockResolvedValue(vi.fn())

    const { unmount } = renderPanel()
    unmount()
    resolveNavigate?.(unlistenNavigate)

    await waitFor(() => {
      expect(unlistenNavigate).toHaveBeenCalledTimes(1)
    })
  })

  it("cleans second listener if hook unmounts between listener registrations", async () => {
    const unlistenNavigate = vi.fn()
    const unlistenShowAbout = vi.fn()
    let resolveShowAbout: ((value: () => void) => void) | null = null

    listenMock
      .mockResolvedValueOnce(unlistenNavigate)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveShowAbout = resolve
          })
      )

    const { unmount } = renderPanel()

    await waitFor(() => {
      expect(listenMock).toHaveBeenCalledTimes(2)
    })

    unmount()
    resolveShowAbout?.(unlistenShowAbout)

    await waitFor(() => {
      expect(unlistenShowAbout).toHaveBeenCalledTimes(1)
    })
  })

  it("returns to home on Escape from a provider view and hides the panel on Escape from home", async () => {
    const requestAnimationFrameSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback: FrameRequestCallback) => {
        callback(0)
        return 0
      })
    const setActiveView = vi.fn()
    const first = renderPanel({ activeView: "a", setActiveView, displayPlugins })
    const container = document.createElement("div")
    container.tabIndex = -1
    document.body.appendChild(container)
    act(() => {
      first.result.current.containerRef.current = container
    })

    const escapeEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    act(() => {
      document.dispatchEvent(escapeEvent)
    })

    expect(escapeEvent.defaultPrevented).toBe(true)
    expect(setActiveView).toHaveBeenCalledWith("home")
    expect(container).toHaveFocus()
    expect(invokeMock).not.toHaveBeenCalledWith("hide_panel")
    first.unmount()

    document.body.removeChild(container)
    requestAnimationFrameSpy.mockRestore()
    setActiveView.mockClear()

    renderPanel({ activeView: "home", setActiveView, displayPlugins })
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })

    expect(setActiveView).not.toHaveBeenCalled()
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("hide_panel"))
  })

  it("ignores Escape from editable targets", () => {
    const setActiveView = vi.fn()
    renderPanel({ activeView: "a", setActiveView, displayPlugins })

    const input = document.createElement("input")
    document.body.appendChild(input)

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })

    expect(setActiveView).not.toHaveBeenCalled()
    expect(invokeMock).not.toHaveBeenCalledWith("hide_panel")
    document.body.removeChild(input)
  })

  it("does not hide the panel on Escape outside Tauri", () => {
    isTauriMock.mockReturnValue(false)
    renderPanel({ activeView: "home" })

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })

    expect(invokeMock).not.toHaveBeenCalledWith("hide_panel")
  })

  it("switches views with Cmd+Arrow navigation", () => {
    const setActiveView = vi.fn()

    const firstHook = renderPanel({
      activeView: "home",
      setActiveView,
      displayPlugins: [{ meta: { id: "a" } }, { meta: { id: "b" } }] as never[],
    })

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", metaKey: true }))
    })

    expect(setActiveView).toHaveBeenCalledWith("a")

    firstHook.unmount()
    setActiveView.mockClear()

    const secondHook = renderPanel({
      activeView: "b",
      setActiveView,
      displayPlugins: [{ meta: { id: "a" } }, { meta: { id: "b" } }] as never[],
    })

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", metaKey: true }))
    })

    expect(setActiveView).toHaveBeenCalledWith("home")
    secondHook.unmount()
  })

  it("ignores Cmd+Arrow navigation from editable targets", () => {
    const setActiveView = vi.fn()
    const { result } = renderPanel({
      activeView: "a",
      setActiveView,
      displayPlugins: [{ meta: { id: "a" } }] as never[],
    })

    const textbox = document.createElement("div")
    textbox.setAttribute("role", "textbox")
    document.body.appendChild(textbox)

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", metaKey: true, bubbles: true }))
    })

    expect(setActiveView).toHaveBeenCalledWith("home")

    setActiveView.mockClear()

    act(() => {
      textbox.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", metaKey: true, bubbles: true }))
    })

    expect(setActiveView).not.toHaveBeenCalled()
    document.body.removeChild(textbox)
    expect(result.current.containerRef.current).toBeNull()
  })

  it.each(["settings", "about", "changelog", "diagnostics", "connection", "missing"])(
    "maps Cmd+Arrow from %s to home or the last provider",
    (view) => {
      const setActiveView = vi.fn()

      renderPanel({
        activeView: view,
        setActiveView,
        displayPlugins: [{ meta: { id: "a" } }, { meta: { id: "b" } }] as never[],
      })

      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", metaKey: true }))
      })

      expect(setActiveView).toHaveBeenCalledWith("home")

      setActiveView.mockClear()

      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", metaKey: true }))
      })

      expect(setActiveView).toHaveBeenCalledWith("b")
    }
  )

  it("focuses the panel container when the window regains focus", () => {
    const requestAnimationFrameSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback: FrameRequestCallback) => {
        callback(0)
        return 0
      })

    const { result } = renderPanel()

    const container = document.createElement("div")
    container.tabIndex = -1
    document.body.appendChild(container)

    act(() => {
      result.current.containerRef.current = container
    })

    act(() => {
      window.dispatchEvent(new Event("focus"))
    })

    expect(container).toHaveFocus()

    document.body.removeChild(container)
    requestAnimationFrameSpy.mockRestore()
  })
})
