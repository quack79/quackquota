import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock, listenMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  listenMock: vi.fn(),
}))

vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))

import { useProbeEvents } from "@/hooks/use-probe-events"

describe("useProbeEvents account batches", () => {
  beforeEach(() => {
    invokeMock.mockReset()
    listenMock.mockReset()
    listenMock.mockResolvedValue(vi.fn())
    invokeMock.mockImplementation(async (_cmd: string, args: any) => ({
      batchId: args.batchId,
      pluginIds: args.pluginIds ?? [],
    }))
  })

  it("passes accountIds only when provided", async () => {
    const { result } = renderHook(() =>
      useProbeEvents({ onResult: vi.fn(), onBatchComplete: vi.fn() })
    )

    await act(() => result.current.startBatch(undefined, ["claude:abcd"]))
    expect(invokeMock).toHaveBeenLastCalledWith(
      "start_probe_batch",
      expect.objectContaining({ accountIds: ["claude:abcd"] })
    )
    const lastArgs = invokeMock.mock.calls.at(-1)?.[1] as Record<string, unknown>
    expect(lastArgs).not.toHaveProperty("pluginIds")

    await act(() => result.current.startBatch(["claude"]))
    const plainArgs = invokeMock.mock.calls.at(-1)?.[1] as Record<string, unknown>
    expect(plainArgs.pluginIds).toEqual(["claude"])
    expect(plainArgs).not.toHaveProperty("accountIds")
  })
})
