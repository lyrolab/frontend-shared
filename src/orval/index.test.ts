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

it("calls through the instance a file exports by default", () => {
  expect(http("export default api").request).toContain(
    'import instance from "../http"',
  )
})

it("writes the addresses of the handlers the same with a slash after the prefix", () => {
  write("packages/backend/openapi.json")
  const file = write("packages/web/src/http.ts", "export default api")
  const addressesOf = (prefix: string) =>
    JSON.stringify(lyrolabOrval(file, { prefix })()).match(/"baseUrl":"[^"]*"/g)
  expect(addressesOf("/custom/")).toEqual(['"baseUrl":"*/custom"'])
  expect(addressesOf("https://api.test/v2/")).toEqual([
    '"baseUrl":"https://api.test/v2"',
  ])
})

it("says what to do when it cannot tell which description", () => {
  expect(() =>
    lyrolabOrval(write("packages/web/a.ts", "export default api"), {
      output: join(root, "out"),
    })(),
  ).toThrow(/No openapi\.json in a back-end package .* Pass its path/)
})
