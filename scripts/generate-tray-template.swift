#!/usr/bin/swift
// Rasterises the monochrome menu bar template SVG into the RGBA PNG that the
// macOS tray loads. Keeps only black + alpha so macOS can tint the template.
//
// Usage: swift scripts/generate-tray-template.swift [input.svg] [output.png] [size]

import AppKit
import Foundation

let args = CommandLine.arguments
let inputPath = args.count > 1 ? args[1] : "branding/quackquota-menubar-template.svg"
let outputPath = args.count > 2 ? args[2] : "src-tauri/icons/tray-icon-template.png"
let size = args.count > 3 ? (Int(args[3]) ?? 64) : 64

guard let data = try? Data(contentsOf: URL(fileURLWithPath: inputPath)),
      let image = NSImage(data: data) else {
    fputs("error: could not load SVG at \(inputPath)\n", stderr)
    exit(1)
}

guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: size,
    pixelsHigh: size,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
) else {
    fputs("error: could not create \(size)x\(size) bitmap\n", stderr)
    exit(1)
}
rep.size = NSSize(width: size, height: size)

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSColor.clear.setFill()
NSRect(x: 0, y: 0, width: size, height: size).fill()
image.draw(
    in: NSRect(x: 0, y: 0, width: size, height: size),
    from: .zero,
    operation: .sourceOver,
    fraction: 1.0
)
NSGraphicsContext.restoreGraphicsState()

guard let png = rep.representation(using: .png, properties: [:]) else {
    fputs("error: could not encode PNG\n", stderr)
    exit(1)
}

do {
    try png.write(to: URL(fileURLWithPath: outputPath))
} catch {
    fputs("error: could not write \(outputPath): \(error)\n", stderr)
    exit(1)
}
