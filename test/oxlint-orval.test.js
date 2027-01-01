import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const presetUrl = new URL("../src/oxlint/index.js", import.meta.url).href

let dir
before(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "oxlint-orval-")))
})
after(() => rmSync(dir, { recursive: true }))

const ORVAL = {
  http: "src/lib/http.ts",
  oldClient: ["src/clients/old", "@acme/old-client"],
}

/** Lints one project holding these files, and says which of its rules each file breaks. */
const lint = (files, orval = ORVAL) => {
  const project = mkdtempSync(join(dir, "project-"))
  for (const [name, content] of Object.entries({
    "oxlint.config.mjs": `import preset from ${JSON.stringify(presetUrl)}\nexport default preset({ orval: ${JSON.stringify(orval)} })\n`,
    "package.json": "{}",
    ...files,
  })) {
    mkdirSync(dirname(join(project, name)), { recursive: true })
    writeFileSync(join(project, name), content)
  }
  const { stdout, stderr } = spawnSync(
    join(repoRoot, "node_modules/.bin/oxlint"),
    ["--config", "oxlint.config.mjs", "--format", "json"],
    { cwd: project, encoding: "utf8" },
  )
  assert.ok(stdout.startsWith("{"), stdout + stderr)
  return JSON.parse(stdout)
    .diagnostics.filter(({ code }) => code?.startsWith("lyrolab("))
    .map(({ code, filename, message }) => ({
      rule: code.slice("lyrolab(".length, -1),
      file: filename,
      message,
    }))
}

/** Checks that each bad example breaks the rule, and that no good one does. */
const checkRule = (rule, { bad, good, folder = "src" }) => {
  const name = (kind, index) => `${folder}/${kind}${index}.test.ts`
  const files = (kind, sources) =>
    Object.fromEntries(
      sources.map((source, index) => [name(kind, index), source]),
    )
  const found = lint({ ...files("bad", bad), ...files("good", good) }).filter(
    (report) => report.rule === rule,
  )
  for (const [index, source] of bad.entries())
    assert.ok(
      found.some(({ file }) => file === name("bad", index)),
      `${rule} should refuse:\n${source}`,
    )
  for (const [index, source] of good.entries())
    assert.deepEqual(
      found.filter(({ file }) => file === name("good", index)),
      [],
      `${rule} should accept:\n${source}`,
    )
}

test("no-handwritten-handlers", () => {
  checkRule("no-handwritten-handlers", {
    bad: [
      `import { http } from "msw"; http.get("*/notes", () => {})`,
      `import { http as network } from "msw"; network.get("*/notes", () => {})`,
      `import { HttpResponse as Answer } from "msw"; Answer.json({})`,
      `import { "http" as network } from "msw"; network.get("*", () => {})`,
      `import * as msw from "msw"; msw.http.get("*", () => {})`,
      `import { http } from "msw/core/http"; http.get("*", () => {})`,
      `export { http as network } from "msw"`,
      `export * from "msw"`,
      `export * as msw from "msw"`,
      `const { http } = await import("msw"); http.get("*", () => {})`,
      `const msw = require("msw"); msw.http.get("*", () => {})`,
      `const msw = await vi.importActual("msw"); msw.http.get("*", () => {})`,
    ],
    good: [
      `import { delay } from "msw"; await delay(1)`,
      `import { setupServer } from "msw/node"; setupServer()`,
      `import type { HttpHandler, http } from "msw"; export type A = [HttpHandler, typeof http]`,
      `import { http } from "@/lib/http"; http.get("/notes")`,
    ],
  })
})

test("no-handwritten-handlers lets a fixture write a handler, not hand MSW over", () => {
  checkRule("no-handwritten-handlers", {
    folder: "fixtures",
    bad: [
      `export { http } from "msw"`,
      `import { http as network } from "msw"; export { network }`,
      `import { http } from "msw"; export const network = http`,
      `import { HttpResponse } from "msw"; export default HttpResponse`,
      `export * from "msw"`,
    ],
    good: [
      `import { http, HttpResponse } from "msw"; export const upload = http.put("https://files.test/*", () => HttpResponse.json({}))`,
    ],
  })
})

const GENERATED = `"@/api/generated/notes/notes.msw"`
const FIXTURE = `import { note } from "../fixtures/note";`
const FIND = `import { getNotesControllerFindMockHandler } from ${GENERATED};`

test("answers-from-fixtures", () => {
  checkRule("answers-from-fixtures", {
    bad: [
      `${FIND} getNotesControllerFindMockHandler()`,
      `${FIND} getNotesControllerFindMockHandler(undefined, { once: true })`,
      `${FIND} getNotesControllerFindMockHandler({ id: "1" })`,
      `import { getNotesControllerFindMockHandler as find } from ${GENERATED}; find({ id: "1" })`,
      `import * as notes from ${GENERATED}; notes.getNotesControllerFindMockHandler({ id: "1" })`,
      `${FIND} getNotesControllerFindMockHandler({ id: "1" } as NoteDto)`,
      `${FIND} getNotesControllerFindMockHandler([{ id: "1" }] satisfies NoteDto[])`,
      `${FIND} getNotesControllerFindMockHandler(() => ({ id: "1" }))`,
      `${FIND} getNotesControllerFindMockHandler(async ({ request }) => { const body = await request.json(); if (body) return { id: body.id }; return note() })`,
      `${FIND} getNotesControllerFindMockHandler(["1", "2"].map((id) => ({ id })))`,
      `${FIND} ${FIXTURE} getNotesControllerFindMockHandler({ ...note(), title: "Milk" })`,
      `${FIND} ${FIXTURE} getNotesControllerFindMockHandler(Object.assign(note(), { title: "Milk" }))`,
      `import { respond } from "@lyrolab/frontend-shared/orval/testing"; ${FIND} getNotesControllerFindMockHandler(respond(202, { id: "1" }))`,
      `import { respond as answer } from "@lyrolab/frontend-shared/orval/testing"; ${FIND} getNotesControllerFindMockHandler(answer(202, { id: "1" }))`,
      `import { respondWith } from "@lyrolab/frontend-shared/orval/testing"; ${FIND} getNotesControllerFindMockHandler(respondWith(() => Response.json({ id: "1" })))`,
      `import { respondWith } from "@lyrolab/frontend-shared/orval/testing"; ${FIND} getNotesControllerFindMockHandler(respondWith(() => new Response(JSON.stringify({ id: "1" }))))`,
      `import { respond } from "@lyrolab/frontend-shared/orval/testing"; ${FIND} getNotesControllerFindMockHandler(respond(Response.json({ id: "1" })))`,
      `import * as testing from "@lyrolab/frontend-shared/orval/testing"; ${FIND} getNotesControllerFindMockHandler(testing.respond(202, { id: "1" }))`,
      `${FIND} getNotesControllerFindMockHandler(() => Promise.resolve({ id: "1" }))`,
      `${FIND} getNotesControllerFindMockHandler(structuredClone({ id: "1" }))`,
      `${FIND} getNotesControllerFindMockHandler(undefined)`,
      `import { getNotesMock } from ${GENERATED}; setupServer(...getNotesMock())`,
      `import { getNotesMock as every } from ${GENERATED}; setupServer(...every())`,
      `export { getNotesControllerFindMockHandler as find } from ${GENERATED}`,
      `export * from ${GENERATED}`,
    ],
    good: [
      `${FIND} ${FIXTURE} getNotesControllerFindMockHandler(note())`,
      `${FIND} ${FIXTURE} getNotesControllerFindMockHandler(note({ title: "Milk", author: { name: "Ada" } }), { once: true })`,
      `${FIND} ${FIXTURE} getNotesControllerFindMockHandler(structuredClone(note()))`,
      `${FIND} ${FIXTURE} getNotesControllerFindMockHandler([])`,
      `${FIND} ${FIXTURE} getNotesControllerFindMockHandler([note(), note({ id: "2" })])`,
      `${FIND} ${FIXTURE} getNotesControllerFindMockHandler(["1", "2"].map((id) => note({ id })))`,
      `${FIND} ${FIXTURE} const NOTE = note(); getNotesControllerFindMockHandler(() => NOTE)`,
      `${FIND} ${FIXTURE} const sent: object[] = []; getNotesControllerFindMockHandler(async ({ request }) => { sent.push({ body: await request.json() }); return note() })`,
      `import { nothing, respond } from "@lyrolab/frontend-shared/orval/testing"; ${FIND} getNotesControllerFindMockHandler(respond(404, { title: "Gone" })); getNotesControllerRemoveMockHandler(nothing)`,
      `import { respondWith } from "@lyrolab/frontend-shared/orval/testing"; import { problem } from "./problem"; ${FIND} getNotesControllerFindMockHandler(respondWith(() => problem(404)))`,
      `import { respondWith } from "@lyrolab/frontend-shared/orval/testing"; ${FIND} getNotesControllerFindMockHandler(respondWith(() => Response.json({ title: "Gone" }, { status: 404 })))`,
      `const getNotesMock = () => []; getNotesMock()`,
      `import { socket } from "./socket"; socket.respond(202, { id: "1" })`,
      `const respond = (status: number, body: object) => [status, body]; respond(202, { id: "1" })`,
      `import { respond } from "./helpers"; respond(202, { id: "1" })`,
    ],
  })
})

test("no-mocked-client", () => {
  checkRule("no-mocked-client", {
    bad: [
      `import { vi } from "vitest"; vi.mock("@/api/generated/notes/notes")`,
      `import { vi as v } from "vitest"; v.mock("../src/api/generated/notes/notes", () => ({}))`,
      `import * as vitest from "vitest"; vitest.vi.doMock("@/lib/http")`,
      `vi.mock(import("./data/queries/useNotes"), () => ({}))`,
      "vi.mock(`@/modules/notes/data/queries/useNotes`)",
      `vi.mock("axios")`,
      `vi.mock("@/clients/old")`,
      `vi.mock("@acme/old-client/notes")`,
      `import * as queries from "@/data/queries/useNotes"; vi.spyOn(queries, "useNotes")`,
      `import { http as client } from "@/lib/http"; vi.spyOn(client, "get")`,
    ],
    good: [
      `vi.mock("@/lib/analytics")`,
      `vi.mock("@/lib/https")`,
      `import { clock } from "@/lib/clock"; vi.spyOn(clock, "now")`,
      `import { NotesPage } from "@/data/queries/useNotes"; NotesPage.mock()`,
    ],
  })
})

test("a client outside the front end is found wherever it is imported from", () => {
  const orval = { oldClient: "../old-client/src" }
  const source = (path) =>
    `import { NotesApi } from "${path}"; new NotesApi(); vi.mock("${path}")`
  const rules = (path) =>
    lint({ "src/notes/a.test.ts": source(path) }, orval).map(({ rule }) => rule)
  assert.deepEqual(rules("../../../old-client/src/api").toSorted(), [
    "no-mocked-client",
    "no-old-client",
  ])
  assert.deepEqual(rules("../../old-client/src/api"), [])
})

test("no-old-client", () => {
  checkRule("no-old-client", {
    bad: [
      `import { NotesApi } from "@/clients/old"; new NotesApi()`,
      `import { NotesApi as Api } from "./clients/old/api"; new Api()`,
      `import type { NoteDto } from "@acme/old-client/models"; export type A = NoteDto`,
      `export { NotesApi as Api } from "@/clients/old"`,
      `export * from "@/clients/old/index.ts"`,
      `const old = await import("@/clients/old"); old.call()`,
      `export type A = import("@/clients/old").NoteDto`,
    ],
    good: [
      `import { useNotesControllerList } from "@/api/generated/notes/notes"; useNotesControllerList()`,
      `import { older } from "@/clients/older"; older()`,
    ],
  })
})

test("`folders` limits the rules about answers, and no other", () => {
  const handler = `import { http } from "msw"; http.get("*", () => {})`
  const mock = `vi.mock("@/lib/http")`
  const old = `import { NotesApi } from "@/clients/old"; new NotesApi()`
  const files = {
    "src/api/generated/notes.msw.ts": handler,
    "src/clients/old/notes.ts": handler,
    "src/notes/a.test.ts": handler,
    "src/tags/a.test.ts": handler,
    "src/tags/b.test.ts": mock,
    "src/tags/c.ts": old,
    "fixtures/upload.ts": handler,
    "fixtures/client.ts": `${mock}; ${old}`,
  }
  const found = (orval) =>
    lint(files, orval)
      .map(({ file, rule }) => `${file} ${rule}`)
      .toSorted()
  const everywhere = [
    "fixtures/client.ts no-mocked-client",
    "fixtures/client.ts no-old-client",
    "src/notes/a.test.ts no-handwritten-handlers",
  ]
  const elsewhere = [
    "src/tags/b.test.ts no-mocked-client",
    "src/tags/c.ts no-old-client",
  ]
  assert.deepEqual(found({ ...ORVAL, folders: ["src/notes/**"] }), [
    ...everywhere,
    ...elsewhere,
  ])
  assert.deepEqual(found(ORVAL), [
    ...everywhere,
    "src/tags/a.test.ts no-handwritten-handlers",
    ...elsewhere,
  ])
  assert.deepEqual(found(false), [])
  assert.equal(lint({ "src/notes/fixtures/a.ts": handler }).length, 1)
})

test("the list of exceptions lets what it counts pass, no more and no less", () => {
  const bad = `import { http, HttpResponse } from "msw"; http.get("*", () => HttpResponse.json(1))`
  const reports = lint({
    "lint-exceptions.json": JSON.stringify({
      "no-handwritten-handlers": {
        "src/same.test.ts": 2,
        "src/more.test.ts": 1,
        "src/fewer.test.ts": 3,
        "src/inner/same.test.ts": 2,
      },
    }),
    // A second list, which nobody would look at.
    "src/lint-exceptions.json": JSON.stringify({
      "no-handwritten-handlers": { "new.test.ts": 2 },
    }),
    // Nor does a package of its own make another project.
    "src/inner/package.json": `{ "type": "module" }`,
    "src/inner/same.test.ts": bad,
    "src/new.test.ts": bad,
    "src/same.test.ts": bad,
    "src/more.test.ts": bad,
    "src/fewer.test.ts": bad,
  })
  const messages = (file) =>
    reports.filter((report) => report.file === file).map((r) => r.message)
  assert.deepEqual(messages("src/same.test.ts"), [])
  assert.deepEqual(messages("src/inner/same.test.ts"), [])
  assert.equal(messages("src/new.test.ts").length, 2)
  assert.equal(messages("src/more.test.ts").length, 2)
  assert.match(
    messages("src/more.test.ts")[0],
    /This file has 2 of these, and lint-exceptions\.json allows 1\./,
  )
  assert.equal(messages("src/fewer.test.ts").length, 1)
  assert.match(messages("src/fewer.test.ts")[0], /Run `lyro-orval exceptions`/)
})
