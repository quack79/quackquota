import { describe, expect, it } from "vitest"
import {
  formatAccountSource,
  getDisplayPluginKey,
  getRowAccountLabel,
  isExtraAccount,
  isFixtureAccount,
} from "@/lib/accounts"
import type { ProviderAccount } from "@/lib/plugin-types"

const baseAccount: ProviderAccount = {
  id: "claude",
  providerId: "claude",
  kind: "default",
  displayLabel: "Current login",
  enabled: true,
}

describe("accounts helpers", () => {
  it("uses the account key for display identity and falls back to the provider id", () => {
    expect(getDisplayPluginKey({ meta: { id: "claude" } })).toBe("claude")
    expect(
      getDisplayPluginKey({ meta: { id: "claude" }, accountKey: "claude:1234" })
    ).toBe("claude:1234")
  })

  it("resolves row labels from output, account, then provider name", () => {
    expect(
      getRowAccountLabel({
        meta: { id: "claude", name: "Claude" },
        data: { accountLabel: "Work" },
        account: { ...baseAccount, displayLabel: "Personal" },
      })
    ).toBe("Work")
    expect(
      getRowAccountLabel({
        meta: { id: "claude", name: "Claude" },
        data: null,
        account: { ...baseAccount, displayLabel: "Personal" },
      })
    ).toBe("Personal")
    expect(getRowAccountLabel({ meta: { id: "claude", name: "Claude" }, data: null })).toBe(
      "Claude"
    )
  })

  it("formats account sources by kind", () => {
    expect(formatAccountSource(baseAccount)).toBe("Current login")
    expect(
      formatAccountSource({
        ...baseAccount,
        kind: "folder",
        id: "claude:abcd",
        configDir: "C:\\Users\\me\\.claude-work",
      })
    ).toBe("Folder: C:\\Users\\me\\.claude-work")
    expect(formatAccountSource({ ...baseAccount, kind: "vault", id: "claude:ef01" })).toBe(
      "Saved login"
    )
    expect(
      formatAccountSource({
        ...baseAccount,
        kind: "fixture",
        id: "claude:fixture",
        fixture: "claude-test",
      })
    ).toBe("Test account")
  })

  it("detects extra accounts and plugin rows", () => {
    expect(isExtraAccount(baseAccount)).toBe(false)
    expect(isExtraAccount({ ...baseAccount, kind: "vault", id: "claude:ef01" })).toBe(true)
    expect(isExtraAccount({ meta: { id: "claude", name: "Claude" } })).toBe(false)
    expect(
      isExtraAccount({
        meta: { id: "claude", name: "Claude" },
        accountKey: "claude:ef01",
      })
    ).toBe(true)
    expect(
      isExtraAccount({
        meta: { id: "claude", name: "Claude" },
        accountKey: "claude",
        account: { ...baseAccount, kind: "folder", id: "claude", configDir: "/x" },
      })
    ).toBe(true)
  })

  it("detects fixture accounts and fixture plugin rows by kind, not label", () => {
    const fixture = {
      ...baseAccount,
      id: "claude:fixture",
      kind: "fixture" as const,
      displayLabel: "Renamed test row",
      fixture: "claude-test-3",
    }
    expect(isFixtureAccount(fixture)).toBe(true)
    expect(
      isFixtureAccount({
        meta: { id: "claude", name: "Claude" },
        account: fixture,
      })
    ).toBe(true)
    expect(
      isFixtureAccount({
        meta: { id: "claude", name: "Claude" },
        account: { ...baseAccount, displayLabel: "Test account" },
      })
    ).toBe(false)
  })
})
