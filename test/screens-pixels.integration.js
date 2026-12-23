import { chromium } from "@playwright/test"
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { deflateSync } from "node:zlib"
import { samePicture } from "../dist/screens/pixels.js"

const chunk = (type, data) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)])
}

const encode = (width, rows) => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(rows.length, 4)
  header.set([8, 2], 8)
  return Buffer.concat([
    Buffer.alloc(8),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(rows.flat()))),
  ])
}

// Two rows of two pixels: the first as it is, the second written against the row above.
const png = ({ first, width = 2 }) =>
  encode(width, [
    [0, first, 40, 60, 20, 40, 60],
    [2, 0, 0, 0, 0, 0, 5],
  ])

test("a colour rounded otherwise is the same picture, a shade away is not", () => {
  assert.equal(samePicture(png({ first: 20 }), png({ first: 24 })), true)
  assert.equal(samePicture(png({ first: 20 }), png({ first: 26 })), false)
  assert.equal(
    samePicture(png({ first: 20 }), png({ first: 20, width: 1 })),
    false,
  )
})

const SIZE = 200

/** A grey picture drawn from the lightness of each point. */
const drawn = (lightness) =>
  encode(
    SIZE,
    Array.from({ length: SIZE }, (_, y) => [
      0,
      ...Array.from({ length: SIZE }, (__, x) => {
        const value = lightness(x, y)
        return [value, value, value]
      }).flat(),
    ]),
  )

/** A black shape whose upper edge is blended by `blend` over its first `length` points. */
const edge = (blend, length) =>
  drawn((x, y) => (y < 100 ? 255 : y === 100 && x < length ? blend : 0))

test("an edge blended otherwise is the same picture, as long as it is a short one", () => {
  assert.equal(samePicture(edge(150, 60), edge(90, 60)), true)
  assert.equal(samePicture(edge(150, 160), edge(90, 160)), false)
  assert.equal(
    samePicture(edge(150, 160), edge(90, 160), { levels: 4, pixels: 200 }),
    true,
  )
  assert.equal(
    samePicture(edge(150, 60), edge(90, 60), { levels: 0, pixels: 0 }),
    false,
  )
})

/** An underline between two rows of points, `thick` of it in the first over `length` of them. */
const underline = (thick, length) =>
  drawn((x, y) => {
    const share = x < length ? thick : 0.7
    if (y === 100) return Math.round(255 * (1 - share))
    return y === 101 ? Math.round(255 * share) : 255
  })

test("a few points of an underline may be drawn otherwise, not the whole of it", () => {
  assert.equal(samePicture(underline(0.7, 0), underline(0.6, 4)), true)
  assert.equal(samePicture(underline(0.7, 0), underline(0.6, 60)), false)
})

test("a blurred layer a few levels off is the same picture, a new background is not", () => {
  const layer = (shift) =>
    drawn((x, y) => 60 + Math.round((x + y) / 4) + (y > 20 ? shift : 0))
  assert.equal(samePicture(layer(0), layer(4)), true)
  assert.equal(samePicture(layer(0), layer(6)), false)
})

let browser

before(async () => {
  browser = await chromium.launch()
})

after(() => browser.close())

const icon = (path, color = "#666") =>
  `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="${color}"><path d="${path}"/></svg>`
const box = (style) => `<div style="width: 12px; height: 12px; ${style}"></div>`
const DOWN = "M6 9l6 6 6-6"

const CHANGES = {
  "one icon for another": [icon(DOWN), icon("M6 15l6-6 6 6")],
  "an icon that is gone": [icon(DOWN), icon("")],
  "a border in another colour": [
    box("border: 1px solid #ccc"),
    box("border: 1px solid #ddd"),
  ],
  "a rounded border in another colour": [
    box("border: 1px solid #e5e7eb; border-radius: 4px"),
    box("border: 1px solid #d1d5db; border-radius: 4px"),
  ],
  "a dot in another colour": [
    box("border-radius: 9px; background: #0a0"),
    box("border-radius: 9px; background: #080"),
  ],
  "a link without its underline": ["<u>link</u>", "link"],
  "a full stop": ["Done.", "Done"],
  "a comma for a full stop": ["1.5", "1,5"],
  "one digit": ["Room 3", "Room 8"],
  "one letter": ["fill", "fiil"],
  "one letter in a pale grey": [
    "<span style='color: #bbb'>o</span>",
    "<span style='color: #bbb'>c</span>",
  ],
}

for (const deviceScaleFactor of [1, 2])
  test(`a small change is still one, ${deviceScaleFactor} pixels to a point`, async () => {
    const page = await browser.newPage({
      viewport: { width: 80, height: 40 },
      deviceScaleFactor,
    })
    const take = async (html) => {
      await page.setContent(
        `<body style="margin: 8px; font: 12px sans-serif">${html}</body>`,
      )
      return page.screenshot()
    }
    for (const [name, [one, other]] of Object.entries(CHANGES))
      assert.equal(samePicture(await take(one), await take(other)), false, name)
    await page.close()
  })
