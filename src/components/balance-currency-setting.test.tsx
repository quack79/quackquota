import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { saveBalanceCurrency } from "@/lib/settings"
import { useAppPreferencesStore } from "@/stores/app-preferences-store"
import { BalanceCurrencySetting } from "./balance-currency-setting"

vi.mock("@/lib/settings", async (original) => ({
  ...(await original<typeof import("@/lib/settings")>()),
  saveBalanceCurrency: vi.fn(),
}))

describe("Balance currency setting", () => {
  beforeEach(() => {
    useAppPreferencesStore.getState().resetState()
    vi.mocked(saveBalanceCurrency).mockResolvedValue(undefined)
  })

  it("renders as a setting row with a select", () => {
    render(<BalanceCurrencySetting />)
    const select = screen.getByLabelText("Balance currency")
    expect(select.tagName).toBe("SELECT")
    expect(select).toHaveValue("USD")
    expect(
      screen.getByText("API balances. GBP values use an estimated conversion.")
    ).toBeInTheDocument()
  })

  it("saves GBP and updates the preference shared by both providers", async () => {
    render(<BalanceCurrencySetting />)
    const select = screen.getByLabelText("Balance currency")
    fireEvent.change(select, { target: { value: "GBP" } })
    await waitFor(() => expect(useAppPreferencesStore.getState().balanceCurrency).toBe("GBP"))
    expect(saveBalanceCurrency).toHaveBeenCalledWith("GBP")
    expect(select).toHaveValue("GBP")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("keeps USD selected if saving fails", async () => {
    vi.mocked(saveBalanceCurrency).mockRejectedValue(new Error("storage error"))
    render(<BalanceCurrencySetting />)
    const select = screen.getByLabelText("Balance currency")
    fireEvent.change(select, { target: { value: "GBP" } })
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save balance currency. Try again."
    )
    expect(useAppPreferencesStore.getState().balanceCurrency).toBe("USD")
    expect(select).toHaveValue("USD")
  })
})
