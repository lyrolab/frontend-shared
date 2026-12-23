import { inflateSync } from "node:zlib"

// Chromium rounds a translucent layer up or down from one run to the next.
const ROUNDING = 2

const paeth = (left: number, up: number, corner: number) => {
  const guess = left + up - corner
  const toLeft = Math.abs(guess - left)
  const toUp = Math.abs(guess - up)
  const toCorner = Math.abs(guess - corner)
  if (toLeft <= toUp && toLeft <= toCorner) return left
  return toUp <= toCorner ? up : corner
}

/** The rows of a screenshot: an 8-bit PNG, with or without alpha, never interlaced. */
const readPng = (png: Buffer) => {
  const parts: Buffer[] = []
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12)
    if (png.toString("latin1", at + 4, at + 8) === "IDAT")
      parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)))
  const width = png.readUInt32BE(16)
  const channels = png[25] === 6 ? 4 : 3
  const data = inflateSync(Buffer.concat(parts))
  const stride = width * channels
  let above = new Uint8Array(stride)
  return {
    channels,
    width,
    height: png.readUInt32BE(20),
    /** To call from the first row to the last: each row is written against the one above it. */
    row: (y: number) => {
      const start = y * (stride + 1)
      const filter = data[start]
      const row = new Uint8Array(stride)
      for (let x = 0; x < stride; x++) {
        const left = x < channels ? 0 : row[x - channels]!
        const up = above[x]!
        const corner = x < channels ? 0 : above[x - channels]!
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
        row[x] = data[start + 1 + x]! + guess
      }
      above = row
      return row
    },
  }
}

/** Whether two screenshots look the same: no colour is further apart than a rounding. */
export const samePicture = (one: Buffer, other: Buffer) => {
  if (one.equals(other)) return true
  const a = readPng(one)
  const b = readPng(other)
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels)
    return false
  for (let y = 0; y < a.height; y++) {
    const rowA = a.row(y)
    const rowB = b.row(y)
    if (rowA.some((value, x) => Math.abs(value - rowB[x]!) > ROUNDING))
      return false
  }
  return true
}
