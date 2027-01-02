import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createContract } from "./contract.js"

let folder: string

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "contract-"))
})

afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

/** A schema only an object with this field matches. */
const withField = (field: string) => ({
  schema: { type: "object", required: [field] },
})

const write = (name: string, paths: object) => {
  const file = join(folder, name)
  writeFileSync(file, JSON.stringify({ openapi: "3.0.0", paths }))
  return file
}

const describing = (responses: object) =>
  createContract(write("api.json", { "/notes": { get: { responses } } }))

const answer = (
  status: number,
  body: object | string,
  type = "application/json",
  path = "/notes",
) => ({
  method: "GET",
  path,
  status,
  type,
  body: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)),
})

describe("the described answer", () => {
  it("is the exact status, then the range, then the default", () => {
    const json = (field: string) => ({
      content: { "application/json": withField(field) },
    })
    const check = describing({
      default: json("other"),
      "4XX": json("range"),
      404: json("exact"),
    })
    expect(check(answer(404, { exact: 1 }))).toEqual([])
    expect(check(answer(404, { range: 1 }))).not.toEqual([])
    expect(check(answer(409, { range: 1 }))).toEqual([])
    expect(check(answer(409, { other: 1 }))).not.toEqual([])
    expect(check(answer(200, { other: 1 }))).toEqual([])
  })

  it.each([204, 409])(
    "has no body when %d is described without one",
    (status) => {
      const check = describing({ [status]: { description: "Nothing" } })
      expect(check(answer(status, ""))).toEqual([])
      expect(check(answer(status, { title: "No" }))).toEqual([
        `GET /notes answers ${status} without a body in the API`,
      ])
    },
  )
})

describe("the schema", () => {
  const check = () =>
    describing({
      200: {
        content: {
          "*/*": withField("any"),
          "application/*": withField("application"),
          "application/*+json": withField("suffix"),
          "application/json; charset=utf-8": withField("json"),
          "application/problem+json": withField("problem"),
        },
      },
    })

  it.each([
    ["application/json", "json"],
    ["Application/JSON;charset=latin1", "json"],
    ["application/problem+json", "problem"],
    ["application/vnd.notes+json", "suffix"],
  ])("is the one of %s", (type, field) => {
    const checkAnswer = check()
    expect(checkAnswer(answer(200, { [field]: 1 }, type))).toEqual([])
    expect(checkAnswer(answer(200, { any: 1 }, type))).not.toEqual([])
  })

  it("is not kept for another type of the same status", () => {
    const checkAnswer = check()
    expect(checkAnswer(answer(200, { json: 1 }))).toEqual([])
    expect(
      checkAnswer(answer(200, { json: 1 }, "application/problem+json")),
    ).not.toEqual([])
  })

  it("covers a type the document does not have with nothing", () => {
    const checkAnswer = describing({
      200: { content: { "image/*": {}, "application/json": {} } },
    })
    expect(checkAnswer(answer(200, "png", "image/png"))).toEqual([])
    expect(checkAnswer(answer(200, "no", "text/plain"))).toEqual([
      "GET /notes answers text/plain, where the API describes image/*, application/json",
    ])
  })
})

describe("two documents", () => {
  const described = (field: string, method = "get") => ({
    [method]: {
      responses: { 200: { content: { "application/json": withField(field) } } },
    },
  })

  it("each check the calls they describe", () => {
    const check = createContract([
      write("main.json", {
        "/notes/{id}": described("note"),
        "/devices/{id}": described("owner", "post"),
      }),
      write("device.json", {
        "/notes/latest": described("latest"),
        "/devices/{id}": described("device"),
      }),
    ])
    const at = (path: string, body: object) =>
      check(answer(200, body, "application/json", path))
    expect(at("/notes/1", { note: 1 })).toEqual([])
    expect(at("/notes/latest", { latest: 1 })).toEqual([])
    expect(at("/devices/1", { device: 1 })).toEqual([])
    expect(at("/devices/1", { owner: 1 })).not.toEqual([])
    expect(at("/orders", {})).toEqual(["GET /orders is not in the API"])
  })

  it("cannot describe the same call", () => {
    expect(() =>
      createContract([
        write("main.json", { "/notes/{id}": described("note") }),
        write("device.json", { "/notes/{noteId}": described("note") }),
      ]),
    ).toThrow(/main\.json and .*device\.json both describe GET \/notes/)
  })
})
