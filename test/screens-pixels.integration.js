import assert from "node:assert/strict"
import { test } from "node:test"
import { deflateSync } from "node:zlib"
import { samePicture } from "../dist/screens/pixels.js"

const chunk = (type, data) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)])
}

// Two rows of two pixels: the first as it is, the second written against the row above.
const png = ({ first, width = 2 }) => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(2, 4)
  header.set([8, 2], 8)
  const row = [first, 40, 60, 20, 40, 60]
  return Buffer.concat([
    Buffer.alloc(8),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, ...row, 2, 0, 0, 0, 0, 0, 5]))),
  ])
}

test("a colour rounded otherwise is the same picture, a shade away is not", () => {
  assert.equal(samePicture(png({ first: 20 }), png({ first: 22 })), true)
  assert.equal(samePicture(png({ first: 20 }), png({ first: 24 })), false)
  assert.equal(
    samePicture(png({ first: 20 }), png({ first: 20, width: 1 })),
    false,
  )
})
