// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { http, HttpResponse } from "msw"
import { setupServer } from "msw/node"
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest"

import { checkAnswers } from "./contract.js"
import { addressStart } from "./prefix.js"
import { networkFailure, respond, respondWith, withParams } from "./testing.js"

const server = setupServer()
const folder = mkdtempSync(join(tmpdir(), "orval-contract-"))

const describeApi = (
  name: string,
  path: string,
  type: string,
  responses = {},
) => {
  const file = join(folder, name)
  const answer = {
    description: "",
    content: { "application/json": { schema: { type } } },
  }
  writeFileSync(
    file,
    JSON.stringify({
      openapi: "3.0.0",
      paths: { [path]: { get: { responses: { 200: answer, ...responses } } } },
      components: {},
    }),
  )
  return file
}

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
afterEach(() => server.resetHandlers())
afterAll(() => {
  server.close()
  rmSync(folder, { recursive: true })
})

const at = "http://app.test/api/notes/1"

it("answers what a handler refuses, and fails as a network does", async () => {
  server.use(
    http.get(at, respond(404, { title: "Gone", status: 404 }), { once: true }),
    http.get(at, respond(304, undefined, { headers: { ETag: "1" } }), {
      once: true,
    }),
    http.get(
      at,
      respondWith(({ params }) => HttpResponse.json(params, { status: 409 })),
      { once: true },
    ),
    http.get(at, networkFailure),
  )
  const refused = await fetch(at)
  expect(refused.status).toBe(404)
  expect(refused.headers.get("Content-Type")).toBe("application/json")
  expect(await refused.json()).toEqual({ title: "Gone", status: 404 })
  const unchanged = await fetch(at)
  expect([unchanged.status, unchanged.headers.get("ETag")]).toEqual([304, "1"])
  expect((await fetch(at)).status).toBe(409)
  await expect(fetch(at)).rejects.toThrow()

  // A response is read once, and a handler may answer many times.
  server.use(http.get(at, respond(HttpResponse.json("made elsewhere"))))
  for (const _ of [1, 2])
    expect(await (await fetch(at)).json()).toBe("made elsewhere")
})

it("limits a handler to one address, and leaves the others to the next", async () => {
  const note = (name: string) =>
    http.get("*/notes/:noteId", () => HttpResponse.json(name))
  server.use(withParams({ noteId: "1" }, note("the first")), note("any other"))
  expect(await (await fetch(at)).json()).toBe("the first")
  expect(await (await fetch("http://app.test/api/notes/2")).json()).toBe(
    "any other",
  )
  expect(() => withParams({ id: "1" }, note("none"))).toThrow(
    "*/notes/:noteId has no :id",
  )
})

it("refuses the answers that no description gives", async () => {
  const check = checkAnswers(server, {
    contract: [
      describeApi("notes.json", "/notes/{noteId}", "string", {
        404: { description: "", content: { "application/json": {} } },
        410: { description: "", content: { "application/problem+json": {} } },
      }),
      describeApi("devices.json", "/devices", "number"),
    ],
  })
  const answer = async (path: string, resolver: () => Response) => {
    server.use(http.get(`*${path}`, resolver))
    await fetch(`http://app.test${path}`).catch(() => undefined)
  }

  await answer("/api/notes/1", () => HttpResponse.json("a note"))
  await answer("/api/devices", () => HttpResponse.json(3))
  await answer("/api/notes/1", respond(404, { title: "Gone" }))
  const problem = { "Content-Type": "application/problem+json" }
  await answer(
    "/api/notes/1",
    respond(410, { title: "Gone", status: 410 }, { headers: problem }),
  )
  await answer("/api/notes/1", respond(503))
  await answer("/api/notes/1", networkFailure)
  await answer("/elsewhere", () => HttpResponse.json({}))
  await check()

  await answer("/api/notes/1", () => HttpResponse.json({ wrong: true }))
  await answer("/api/notes/1", respond(409))
  await answer("/api/unknown", () => HttpResponse.json("a note"))
  await expect(check()).rejects.toThrow(
    [
      "Mocked answers the API never gives:",
      "- GET /api/notes/1, 200: GET /notes/{noteId}: must be string",
      "- GET /api/notes/1, 409: GET /notes/{noteId} never answers 409 in the API",
      "- GET /api/unknown, 200: GET /unknown is not in the API",
    ].join("\n"),
  )
  await check()
})

it.each([
  ["/api", "/tenant/api/notes/1"],
  ["/api/", "/api/notes/1/"],
  ["", "/tenant/notes/1"],
  ["http://app.test/api/", "/api/notes/1"],
])(
  "checks with the prefix %j what a handler answers at %s",
  async (prefix, path) => {
    const check = checkAnswers(server, {
      contract: describeApi("prefix.json", "/notes/{noteId}", "string"),
      prefix,
    })
    server.use(
      http.get(`${addressStart(prefix)}/notes/:noteId`, () =>
        HttpResponse.json({ wrong: true }),
      ),
    )
    await fetch(`http://app.test${path}`)
    await expect(check()).rejects.toThrow("GET /notes/{noteId}: must be string")
  },
)

it("tries the path as it was asked first, with a slash at its end", async () => {
  const check = checkAnswers(server, {
    contract: describeApi("slash.json", "/v1/me/", "string"),
  })
  let answer: string | object = "Ada"
  server.use(http.get("*/api/v1/me/", () => HttpResponse.json(answer)))
  await fetch("http://app.test/api/v1/me/")
  await check()
  answer = { wrong: true }
  await fetch("http://app.test/tenant/api/v1/me/")
  await expect(check()).rejects.toThrow("GET /v1/me/: must be string")
})

it("leaves out what is not described when the prefix is the root", async () => {
  const check = checkAnswers(server, {
    contract: describeApi("root.json", "/notes/{noteId}", "string"),
    prefix: "/",
  })
  server.use(
    http.get("https://cdn.test/images/foo", () => HttpResponse.json({})),
    http.get("*/notes/:noteId", () => HttpResponse.json({ wrong: true })),
  )
  await fetch("https://cdn.test/images/foo")
  await check()
  await fetch("http://app.test/notes/1")
  await expect(check()).rejects.toThrow("GET /notes/{noteId}: must be string")
})

it("leaves an answer that comes late out of the next test", async () => {
  const check = checkAnswers(server, {
    contract: describeApi("late.json", "/notes/{noteId}", "string"),
  })
  let release = () => {}
  const wait = new Promise<void>((resolve) => (release = resolve))
  const asked = vi.fn()
  server.use(
    http.get(at, async () => {
      asked()
      await wait
      return HttpResponse.json({ wrong: true })
    }),
  )
  const late = fetch(at)
  await vi.waitFor(() => expect(asked).toHaveBeenCalled())
  await check()
  release()
  await late
  await check()
})
