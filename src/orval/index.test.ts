import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { lyrolabOrval } from "./index.js"

let root: string
const write = (name: string, content = "{}") => {
  const file = join(root, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lyro-orval-"))
  mkdirSync(join(root, "packages/web"), { recursive: true })
  mkdirSync(join(root, ".git"))
  vi.spyOn(process, "cwd").mockReturnValue(join(root, "packages/web"))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true })
})

const http = (source: string) => {
  write("packages/backend/openapi.json")
  const file = write("packages/web/src/http.ts", source)
  const output = join(root, "packages/web/src/api")
  const config = lyrolabOrval(file, { output })()
  return { config, request: readFileSync(join(output, "request.ts"), "utf8") }
}

it("finds the description in the back-end package", () => {
  const { config } = http("export default axios.create()")
  expect(config).toMatchObject({
    api: { input: join(root, "packages/backend/openapi.json") },
  })
})

it("takes the instance a file exports by default, or the only one it creates", () => {
  expect(http("export default api").request).toContain(
    'import instance from "../http"',
  )
  expect(http("export const api = axios.create({})").request).toContain(
    'import { api as instance } from "../http"',
  )
})

it("says what to do when it cannot tell which instance, or which description", () => {
  expect(() =>
    http("export const a = axios.create()\nexport const b = axios.create()"),
  ).toThrow(/names 2 axios instances\. Export the one of this API by default/)
  expect(() => http("export const url = 1")).toThrow(/names no axios instances/)
  rmSync(join(root, "packages/backend"), { recursive: true })
  expect(() =>
    lyrolabOrval(write("packages/web/a.ts", "export default api"), {
      output: join(root, "out"),
    })(),
  ).toThrow(/No openapi\.json in a back-end package .* Pass its path/)
})
