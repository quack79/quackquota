import fs from "node:fs"
import path from "node:path"
import { render } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { PanelHeader } from "@/components/qq/panel-header"

const css = fs.readFileSync(path.resolve(process.cwd(), "src/index.css"), "utf8")

function blockVariables(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`Missing CSS block ${selector}`)
  const end = css.indexOf("}", start)
  const block = css.slice(start, end)
  const vars: Record<string, string> = {}
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[match[1]!] = match[2]!.trim()
  }
  return vars
}

function luminance(hex: string): number {
  const clean = hex.replace("#", "")
  const channels = [0, 2, 4].map((offset) => parseInt(clean.slice(offset, offset + 2), 16) / 255)
  const linear = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}

function contrast(a: string, b: string): number {
  const first = luminance(a)
  const second = luminance(b)
  const lighter = Math.max(first, second)
  const darker = Math.min(first, second)
  return (lighter + 0.05) / (darker + 0.05)
}

describe("header focus outline contrast", () => {
  it("uses a header-specific focus colour with at least 3:1 contrast in both themes", () => {
    for (const selector of [":root", ":root.dark"]) {
      const vars = blockVariables(selector)
      const focus = vars["--qq-focus-on-header"]
      const header = vars["--qq-header"]
      expect(focus, `${selector} --qq-focus-on-header`).toBeTruthy()
      expect(header, `${selector} --qq-header`).toBeTruthy()
      expect(contrast(focus!, header!), `${selector} header focus contrast`).toBeGreaterThanOrEqual(3)
    }
    expect(css).toMatch(
      /\.qq-header\s+:where\([^)]*\):focus-visible\s*\{[^}]*outline-color:\s*var\(--qq-focus-on-header\)/s
    )
  })

  it("marks the panel header with the qq-header scope", () => {
    const { container } = render(<PanelHeader title="Usage" onSettings={vi.fn()} />)
    expect(container.querySelector("header")).toHaveClass("qq-header")
  })
})
