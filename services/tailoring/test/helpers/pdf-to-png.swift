import Foundation
import PDFKit
import AppKit

let args = CommandLine.arguments
guard args.count >= 3 else {
  fputs("Usage: swift pdf-to-png.swift <input.pdf> <output.png>\n", stderr)
  exit(1)
}

let pdfPath = args[1]
let pngPath = args[2]

guard let doc = PDFDocument(url: URL(fileURLWithPath: pdfPath)),
      let page = doc.page(at: 0) else {
  fputs("Failed to open PDF or page 0: \(pdfPath)\n", stderr)
  exit(1)
}

let bounds = page.bounds(for: .mediaBox)
let scale: CGFloat = 2.0
let width = Int(bounds.width * scale)
let height = Int(bounds.height * scale)

guard let rep = NSBitmapImageRep(
  bitmapDataPlanes: nil,
  pixelsWide: width,
  pixelsHigh: height,
  bitsPerSample: 8,
  samplesPerPixel: 4,
  hasAlpha: true,
  isPlanar: false,
  colorSpaceName: .deviceRGB,
  bytesPerRow: 0,
  bitsPerPixel: 0
) else {
  fputs("Failed to allocate bitmap\n", stderr)
  exit(1)
}

NSGraphicsContext.saveGraphicsState()
if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
  NSGraphicsContext.current = ctx
  let cg = ctx.cgContext
  cg.setFillColor(NSColor.white.cgColor)
  cg.fill(CGRect(x: 0, y: 0, width: width, height: height))
  cg.scaleBy(x: scale, y: scale)
  page.draw(with: .mediaBox, to: cg)
}
NSGraphicsContext.restoreGraphicsState()

guard let pngData = rep.representation(using: .png, properties: [:]) else {
  fputs("Failed to encode PNG\n", stderr)
  exit(1)
}

try pngData.write(to: URL(fileURLWithPath: pngPath))
print("Rendered \(pngPath) (\(width)x\(height))")
