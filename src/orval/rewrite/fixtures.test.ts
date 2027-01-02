import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"

import { Fixtures } from "./fixtures.js"

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "fixtures-"))
})
afterEach(() => rmSync(folder, { recursive: true }))

const given = new Map([["name", '"Ada"']])
const open = () => new Fixtures(folder, "@/model")

it("never takes the place of a file that holds something else", () => {
  const file = join(folder, "me.ts")
  const mine = "export const me = { name: 'Lin' }\n"
  writeFileSync(file, mine)
  const fixtures = open()
  expect(fixtures.get("MeDto", ["name"], given)).toMatch(
    /`me\.ts` holds something else/,
  )
  expect(fixtures.written.size).toBe(0)
  expect(readFileSync(file, "utf8")).toBe(mine)
})

it("gives one file to one model", () => {
  const fixtures = open()
  expect(fixtures.get("TagDto", ["name"], given)).toMatchObject({ name: "tag" })
  expect(fixtures.get("TagResponse", ["name"], given)).toMatch(
    /`tag\.ts` holds something else/,
  )
  expect([...fixtures.written.values()]).toEqual([
    `import type { TagDto } from "@/model"

export const tag = (overrides: Partial<TagDto> = {}): TagDto => ({
  name: "Ada",
  ...overrides,
})
`,
  ])
})

it("invents no value", () => {
  expect(open().get("TagDto", ["name", "author"], given)).toMatch(
    /does not write out `author`/,
  )
})
