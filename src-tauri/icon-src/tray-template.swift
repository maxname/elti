// Cuts the glyph out of the icon master as a menu bar template: black where
// the glyph is, clear elsewhere, square, at the given size.
import AppKit

let args = CommandLine.arguments
let input = URL(fileURLWithPath: args[1])
let output = URL(fileURLWithPath: args[2])
let size = Int(args[3])!

guard let source = NSImage(contentsOf: input),
      let cg = source.cgImage(forProposedRect: nil, context: nil, hints: nil) else { fatalError("cannot read") }
let w = cg.width, h = cg.height
var pixels = [UInt8](repeating: 0, count: w * h * 4)
let space = CGColorSpaceCreateDeviceRGB()
let ctx = CGContext(data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                    space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))

// How much of a pixel is glyph: the glyph is orange, the ground a near-black grey.
var mask = [UInt8](repeating: 0, count: w * h)
var minX = w, minY = h, maxX = 0, maxY = 0
for y in 0..<h {
  for x in 0..<w {
    let i = (y * w + x) * 4
    let r = Double(pixels[i]), b = Double(pixels[i + 2])
    let t = max(0, min(1, (r - b - 40) / 120))
    let a = UInt8(t * 255)
    mask[y * w + x] = a
    if a > 128 { minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y) }
  }
}
let side = max(maxX - minX, maxY - minY) + 1
let cx = (minX + maxX) / 2, cy = (minY + maxY) / 2
// A little room around the glyph, as menu bar icons have.
let box = Int(Double(side) * 1.2)
let ox = cx - box / 2, oy = cy - box / 2

var crop = [UInt8](repeating: 0, count: box * box * 4)
for y in 0..<box {
  for x in 0..<box {
    let sx = ox + x, sy = oy + y
    guard sx >= 0, sy >= 0, sx < w, sy < h else { continue }
    let a = mask[sy * w + sx]
    let i = (y * box + x) * 4
    crop[i + 3] = a   // black, premultiplied: colour stays 0
  }
}
let cropCtx = CGContext(data: &crop, width: box, height: box, bitsPerComponent: 8, bytesPerRow: box * 4,
                        space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
let cropped = cropCtx.makeImage()!

let outCtx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: size * 4,
                       space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
outCtx.interpolationQuality = .high
outCtx.draw(cropped, in: CGRect(x: 0, y: 0, width: size, height: size))
let rep = NSBitmapImageRep(cgImage: outCtx.makeImage()!)
try! rep.representation(using: .png, properties: [:])!.write(to: output)
print("glyph box \(minX),\(minY)–\(maxX),\(maxY) → \(size)px")
