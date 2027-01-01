import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { delimiter, dirname, join } from "node:path"
import { after, before, describe, test } from "node:test"

// Generates the client of a small app, then tests, lints and rewrites that app with it.

const root = join(import.meta.dirname, "..")
// Inside the repository, where the app finds this package and its tools.
const folder = mkdtempSync(join(import.meta.dirname, ".orval-"))
const web = join(folder, "web")

const run = (command, ...args) => {
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd: web,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: join(root, "node_modules/.bin") + delimiter + process.env.PATH,
    },
  })
  return { status, output: stdout + stderr }
}

const succeed = (...command) => {
  const { status, output } = run(...command)
  assert.equal(status, 0, output)
  return output
}

const git = (...args) =>
  execFileSync(
    "git",
    ["-c", "user.name=Ada", "-c", "user.email=ada@example.test", ...args],
    { cwd: folder },
  )

const lyroOrval = (...args) =>
  run(process.execPath, join(root, "dist/orval/bin.js"), ...args)

const write = (name, content) => {
  mkdirSync(dirname(join(web, name)), { recursive: true })
  writeFileSync(join(web, name), content)
}

const read = (name) => readFileSync(join(web, name), "utf8")

before(() => {
  cpSync(join(import.meta.dirname, "orval-app"), folder, {
    recursive: true,
    filter: (file) => !file.includes("generated"),
  })
  // Its own repository: this one ignores the folder, and so would the formatter.
  git("init", "--quiet")
  succeed("orval")
})
after(() => rmSync(folder, { recursive: true }))

test("the generated client compiles, and its handlers hold no random data", () => {
  succeed("tsc", "--noEmit")
  const handlers = read("src/api/generated/notes/notes.msw.ts")
  assert.doesNotMatch(handlers, /faker/)
  assert.match(
    read("src/api/generated/model/noteStatus.ts"),
    /InReview: "in_review"/,
  )
})

test("generating again changes nothing until the description does", () => {
  const check = () => {
    succeed("orval")
    git("add", "--intent-to-add", "web/src/api/generated")
    return run("git", "diff", "--exit-code", "--", "src/api/generated").status
  }
  git("add", ".")
  git("commit", "--quiet", "--message", "client")
  assert.equal(check(), 0)

  const description = join(folder, "backend/openapi.json")
  const current = readFileSync(description, "utf8")
  writeFileSync(description, current.replaceAll('"locale"', '"language"'))
  assert.equal(check(), 1)
  writeFileSync(description, current)
  succeed("orval")
})

test("the app's tests pass with the handlers, and its files keep the rules", () => {
  succeed("vitest", "--run")
  succeed("oxlint")
})

const IMPORTS = `import { http, HttpResponse } from "msw"

import { server } from "./server"

`

/** Handlers it rewrites: what the file says before, and parts of what it says after. */
const rewritten = {
  "answers from elsewhere, and a handler that answers once": {
    from: `import { note } from "../fixtures/note"

server.use(
  http.get("*/api/v1/notes/:id", () => HttpResponse.json(note()), { once: true }),
)
`,
    to: [
      `getNotesControllerFindMockHandler(() => note(), { once: true })`,
      `import { getNotesControllerFindMockHandler } from "@/api/generated/notes/notes.msw"`,
    ],
    gone: [`"msw"`],
  },
  "an address in pieces": {
    from: `const NOTE = { id: "note-7" }
const API = "*/api/v1"
const path = \`\${API}/notes/\${NOTE.id}\`

server.use(http.delete(path, () => new HttpResponse(null, { status: 204 })))
`,
    to: [
      `withParams({ noteId: NOTE.id }, getNotesControllerRemoveMockHandler(nothing))`,
    ],
  },
  "a full answer, which keeps what the test speaks of": {
    from: `server.use(
  http.get("*/api/v1/me", () => HttpResponse.json({ name: "Grace", locale: "fr" })),
)
export const expected = "Grace"
`,
    to: [`getGetMeMockHandler(me({ name: "Grace", locale: "fr" }))`],
  },
  "refusals, failures and helpers, in one function": {
    from: `import { note } from "../fixtures/note"

const problem = (status: number) => Response.json({ code: "no" }, { status })

server.use(
  http.get("*/api/v1/notes/:noteId", ({ params }) => {
    if (params.noteId === "1") return problem(403)
    if (params.noteId === "2")
      return HttpResponse.json({ code: "gone" }, { status: 404 })
    return params.noteId === "3" ? HttpResponse.error() : HttpResponse.json(note())
  }),
  http.post("*/api/v1/notes", () => problem(500)),
  http.get("*/api/v1/me", () => new HttpResponse(null, { status: 401 })),
)
`,
    to: [
      `return respond(problem(403))()`,
      `return respond(404, { code: "gone" })()`,
      `return params.noteId === "3" ? networkFailure() : note()`,
      `getNotesControllerCreateMockHandler(respondWith(() => problem(500)))`,
      `getGetMeMockHandler(respond(401))`,
    ],
  },
  "an answer that changes, and one written by a function": {
    from: `import type { NoteDto } from "@/api/generated/model"

const made = (id: string): NoteDto => ({
  id,
  title: "Made",
  status: "published",
  archivedAt: null,
  author: { id: "ada", name: "Ada" },
  reviewer: null,
  priority: null,
})
let notes = [made("1")]

server.use(
  http.get("*/api/v1/notes", () =>
    HttpResponse.json({ items: notes, nextCursor: null }),
  ),
  http.post("*/api/v1/notes", async ({ request }) => {
    const { title } = (await request.json()) as { title: string }
    const created = { ...made("2"), title }
    notes = [...notes, created]
    return HttpResponse.json(created, { status: 201 })
  }),
  http.delete("*/api/v1/notes/:noteId", ({ params }) => {
    notes = notes.filter(({ id }) => id !== params.noteId)
    return new HttpResponse(null, { status: 204 })
  }),
)
`,
    to: [
      `note({ id, title: "Made", status: "published", author: noteAuthor() })`,
      `getNotesControllerListMockHandler(() => notePage({ items: notes }))`,
      `const created = note({ ...made("2"), title })`,
      `return created\n`,
      `    notes = notes.filter(({ id }) => id !== params.noteId)
  }),`,
    ],
  },
  "a name the test already gives to something else": {
    from: `const me = { name: "Lin", locale: "en" as const }

server.use(http.get("*/api/v1/me", () => HttpResponse.json({ ...me, name: "Kay" })))
`,
    to: [`me as meFixture`, `meFixture({ ...me, name: "Kay" })`],
  },
}

/** Handlers it leaves, each with the reason it gives. */
const left = {
  "an address of another company": [
    `http.get("https://files.test/v1/me", () => HttpResponse.json({}))`,
    /is not under/,
  ],
  "an address the API does not have": [
    `http.get("*/api/v1/tags", () => HttpResponse.json([]))`,
    /The API has no GET `\/api\/v1\/tags`/,
  ],
  "an address with a part only known later": [
    `...["a", "b"].map((name) => http.get(\`*/api/v1/\${name}\`, () => HttpResponse.json([])))`,
    /holds `name`, whose value is unknown/,
  ],
  "an address with a pattern": [
    `http.get("*/api/v1/notes/*", () => HttpResponse.json([]))`,
    /is not a plain address/,
  ],
  "a parameter by another name": [
    `http.delete("*/api/v1/notes/:id", ({ params }) => { console.log(params.id); return new HttpResponse(null, { status: 204 }) })`,
    /another name than the API's/,
  ],
  "another status": [
    `http.post("*/api/v1/notes", () => HttpResponse.json({}))`,
    /answers 200, where the API answers 201/,
  ],
  headers: [
    `http.get("*/api/v1/me", () => HttpResponse.json({ name: "a", locale: "en" }, { headers: { ETag: "1" } }))`,
    /sets headers/,
  ],
  "a call that passes through": [
    `http.get("*/api/v1/me", ({ request }) => request.url.includes("x") ? HttpResponse.json({ name: "a", locale: "en" }) : undefined)`,
    /lets some calls through/,
  ],
  "an answer caught by a `try`": [
    `http.get("*/api/v1/me", () => { try { return HttpResponse.error() } catch { return HttpResponse.error() } })`,
    /within a `try`/,
  ],
  "an answer with a wrong field": [
    `http.get("*/api/v1/me", () => HttpResponse.json({ name: "a", locale: "xx" }))`,
    /would no longer compile/,
  ],
  "a picture": [
    `http.get("*/api/v1/notes/:noteId/picture", () => new HttpResponse("picture"))`,
    /a text or a file/,
  ],
  "a body the API does not describe": [
    `http.delete("*/api/v1/notes/:noteId", () => HttpResponse.json({}, { status: 204 }))`,
    /a body, where the API describes none/,
  ],
}

describe("lyro-orval rewrite", () => {
  let output
  const fileOf = (kind, index) => `test/${kind}-${index}.ts`

  before(() => {
    for (const [index, { from }] of Object.values(rewritten).entries())
      write(fileOf("rewritten", index), IMPORTS + from)
    for (const [index, [handler]] of Object.values(left).entries())
      write(fileOf("left", index), `${IMPORTS}server.use(${handler})\n`)
    const result = lyroOrval("rewrite")
    assert.equal(result.status, 0, result.output)
    output = result.output
  })

  for (const [index, [name, { to, gone = [] }]] of Object.entries(
    rewritten,
  ).entries())
    test(`rewrites ${name}`, () => {
      const text = read(fileOf("rewritten", index))
      for (const part of to)
        assert.ok(text.includes(part), `${part}\n\n${text}`)
      for (const part of gone) assert.ok(!text.includes(part), text)
    })

  for (const [index, [name, [handler, reason]]] of Object.entries(
    left,
  ).entries())
    test(`leaves and lists ${name}`, () => {
      const file = fileOf("left", index)
      assert.equal(read(file), `${IMPORTS}server.use(${handler})\n`)
      const [, listed] = output.split(`${file}:5`)
      assert.match(listed ?? output, reason)
    })

  test("writes the fixtures it needs, and keeps those of the project", () => {
    assert.equal(
      read("fixtures/me.ts"),
      `import type { MeDto } from "@/api/generated/model"

export const me = (overrides: Partial<MeDto> = {}): MeDto => ({
  name: "name",
  locale: "en",
  ...overrides,
})
`,
    )
    assert.equal(
      read("fixtures/note.ts"),
      readFileSync(
        join(import.meta.dirname, "orval-app/web/fixtures/note.ts"),
        "utf8",
      ),
    )
    succeed("tsc", "--noEmit")
  })

  test("says how much it did", () => {
    assert.match(output, /10 of 22 handlers rewritten/)
  })
})

describe("lyro-orval exceptions", () => {
  const LIST = "lint-exceptions.json"
  const old = `import { http } from "msw"\n\nexport const handler = http.get("*", () => undefined)\n`

  before(() => {
    for (const file of readdirSync(join(web, "test")))
      if (/^(left|rewritten)-/.test(file)) rmSync(join(web, "test", file))
    write("test/one.ts", old)
    write("test/two.ts", old)
  })

  test("lists the present ones, then only shrinks", () => {
    assert.match(lyroOrval("exceptions").output, /holds 2 exceptions/)
    assert.deepEqual(JSON.parse(read(LIST)), {
      "no-handwritten-handlers": { "test/one.ts": 1, "test/two.ts": 1 },
    })
    succeed("oxlint")
    git("add", ".")
    git("commit", "--quiet", "--message", "base")

    rmSync(join(web, "test/one.ts"))
    renameSync(join(web, "test/two.ts"), join(web, "test/moved.ts"))
    git("add", ".")
    assert.match(lyroOrval("exceptions").output, /holds 1 exceptions/)
    assert.deepEqual(JSON.parse(read(LIST)), {
      "no-handwritten-handlers": { "test/moved.ts": 1 },
    })
    assert.equal(lyroOrval("exceptions", "--since", "HEAD").status, 0)

    write("test/new.ts", old)
    const refused = lyroOrval("exceptions")
    assert.equal(refused.status, 1)
    assert.match(
      refused.output,
      /test\/new\.ts has 1 of lyrolab\/no-handwritten-handlers, and may have 0/,
    )
  })

  test("refuses one added by hand", () => {
    const list = JSON.parse(read(LIST))
    list["no-handwritten-handlers"]["test/new.ts"] = 1
    write(LIST, JSON.stringify(list))
    assert.equal(run("oxlint").status, 0)
    const { status, output } = lyroOrval("exceptions", "--since", "HEAD")
    assert.equal(status, 1)
    assert.match(output, /only shrinks/)
  })
})
