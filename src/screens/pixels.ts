import { inflateSync } from "node:zlib"

/** How far apart two screenshots of the same screen may be. */
export interface Tolerance {
  /** How far apart a colour may be anywhere, out of 255: a blurred or translucent layer. */
  levels: number
  /** How many pixels of a picture may be blended otherwise along its edges. */
  pixels: number
}

export const DEFAULT_TOLERANCE: Tolerance = { levels: 4, pixels: 100 }

// An edge drawn otherwise moves by a part of the contrast around it; a stroke that comes or goes
// moves by most of it.
const BLEND = 0.5
// A colour found nowhere around is more often a new one, as a border's, than an edge drawn
// otherwise: a few of them are enough.
const NEW_COLOUR = 12

const paeth = (left: number, up: number, corner: number) => {
  const guess = left + up - corner
  const toLeft = Math.abs(guess - left)
  const toUp = Math.abs(guess - up)
  const toCorner = Math.abs(guess - corner)
  if (toLeft <= toUp && toLeft <= toCorner) return left
  return toUp <= toCorner ? up : corner
}

/** The pixels of a screenshot: an 8-bit PNG, with or without alpha, never interlaced. */
const readPng = (png: Buffer) => {
  const parts: Buffer[] = []
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12)
    if (png.toString("latin1", at + 4, at + 8) === "IDAT")
      parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)))
  const width = png.readUInt32BE(16)
  const channels = png[25] === 6 ? 4 : 3
  const data = inflateSync(Buffer.concat(parts))
  const stride = width * channels
  const height = png.readUInt32BE(20)
  const pixels = new Uint8Array(stride * height)
  // Each row is written against the one above it.
  for (let y = 0; y < height; y++) {
    const from = y * (stride + 1) + 1
    const to = y * stride
    const filter = data[from - 1]
    for (let x = 0; x < stride; x++) {
      const left = x < channels ? 0 : pixels[to + x - channels]!
      const up = y === 0 ? 0 : pixels[to + x - stride]!
      const corner =
        x < channels || y === 0 ? 0 : pixels[to + x - stride - channels]!
      const guess =
        filter === 1
          ? left
          : filter === 2
            ? up
            : filter === 3
              ? (left + up) >> 1
              : filter === 4
                ? paeth(left, up, corner)
                : 0
      pixels[to + x] = data[from + x]! + guess
    }
  }
  return { channels, width, height, pixels }
}

type Picture = ReturnType<typeof readPng>

/** The darkest and the lightest a channel gets in a pixel and those around it. */
const rangeAround = (
  { pixels, channels, width, height }: Picture,
  at: number,
) => {
  const pixel = Math.floor(at / channels)
  const channel = at % channels
  const x = pixel % width
  const y = Math.floor(pixel / width)
  let low = 255
  let high = 0
  for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++)
    for (
      let column = Math.max(0, x - 1);
      column <= Math.min(width - 1, x + 1);
      column++
    ) {
      const value = pixels[(row * width + column) * channels + channel]!
      low = Math.min(low, value)
      high = Math.max(high, value)
    }
  return [low, high] as const
}

/** What a pixel takes from the tolerance: nothing when it is the same, all of it when it changed. */
const costOf = (a: Picture, b: Picture, pixel: number, levels: number) => {
  let cost = 0
  for (let at = pixel * a.channels; at < (pixel + 1) * a.channels; at++) {
    const one = a.pixels[at]!
    const other = b.pixels[at]!
    const apart = Math.abs(one - other)
    if (apart <= levels) continue
    const [lowA, highA] = rangeAround(a, at)
    const [lowB, highB] = rangeAround(b, at)
    if (apart > BLEND * Math.min(highA - lowA, highB - lowB)) return Infinity
    const known =
      Math.min(one - lowB, highB - one, other - lowA, highA - other) >= -levels
    cost = Math.max(cost, known ? 1 : NEW_COLOUR)
  }
  return cost
}

/** Whether two screenshots look the same, but for what the browser draws otherwise from one run to the next. */
export const samePicture = (
  one: Buffer,
  other: Buffer,
  { levels, pixels }: Tolerance = DEFAULT_TOLERANCE,
) => {
  if (one.equals(other)) return true
  const a = readPng(one)
  const b = readPng(other)
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels)
    return false
  let cost = 0
  for (let pixel = 0; pixel < a.width * a.height; pixel++) {
    cost += costOf(a, b, pixel, levels)
    if (cost > pixels) return false
  }
  return true
}
