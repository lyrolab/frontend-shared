import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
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
    filter: (file) => !/generated|node_modules/.test(file),
  })
  // Its own repository: this one ignores the folder, and so would the formatter.
  git("init", "--quiet")
  // As a project that depends on this package.
  write("package.json", "{}")
  writeFileSync(join(folder, ".gitignore"), "node_modules\n")
  mkdirSync(join(web, "node_modules/@lyrolab"), { recursive: true })
  symlinkSync(root, join(web, "node_modules/@lyrolab/frontend-shared"))
  succeed("orval")
})
after(() => rmSync(folder, { recursive: true }))

test("the generated client compiles, asks for the key of an identity, and holds no random data", () => {
  succeed("tsc", "--noEmit")
  const handlers = read("src/api/generated/notes/notes.msw.ts")
  assert.doesNotMatch(handlers, /faker/)
  assert.match(
    read("src/api/generated/model/noteStatus.ts"),
    /InReview: "in_review"/,
  )
})

const commit = (message) => {
  git("add", "--all")
  git("commit", "--quiet", "--allow-empty", "--message", message)
}

test("`lyro-orval check` refuses a committed client Orval would write otherwise", () => {
  const notes = "src/api/generated/notes/notes.ts"
  const refuses = (name) => {
    const { status, output } = lyroOrval("check")
    assert.equal(status, 1, output)
    assert.match(output, new RegExp(name.replaceAll(".", "\\.")))
  }
  refuses("src/api/generated/")
  commit("client")
  assert.equal(lyroOrval("check").status, 0)

  const current = read(notes)
  rmSync(join(web, notes))
  commit("deleted")
  refuses(notes)
  write(notes, `${current}\nexport const mine = 1\n`)
  commit("edited")
  refuses(notes)
  commit("generated again")

  const description = join(folder, "backend/openapi.json")
  const api = readFileSync(description, "utf8")
  writeFileSync(description, api.replaceAll('"locale"', '"language"'))
  refuses("src/api/generated/model/meDto.ts")
  writeFileSync(description, api)
  assert.equal(lyroOrval("check").status, 0)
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
    to: [`{ noteId: NOTE.id }`, `getNotesControllerRemoveMockHandler(nothing)`],
  },
  "a constant that can still change": {
    from: `const ME = { name: "Lin", locale: "en" as const }
const GONE = { code: "gone" }

server.use(
  http.get("*/api/v1/me", () => HttpResponse.json(ME)),
  http.get("*/api/v1/notes/:noteId", () => HttpResponse.json(GONE, { status: 404 })),
)
ME.name = "Kay"
GONE.code = "deleted"
`,
    to: [
      `getGetMeMockHandler(() => ME)`,
      `getNotesControllerFindMockHandler(() => respond(404, GONE)())`,
    ],
  },
  "MSW by another name": {
    from: `import * as network from "msw"

server.use(
  network.http.get("*/api/v1/me", () =>
    network.HttpResponse.json({ code: "no" }, { status: 403 }),
  ),
)
`,
    to: [`getGetMeMockHandler(respond(403, { code: "no" }))`],
    gone: [`"msw"`],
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
      `note({ id, title: "Made", status: "published" })`,
      `getNotesControllerListMockHandler(() => ({ items: notes, nextCursor: null }))`,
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
  "a handler that would take the calls of another host": [
    `http.get("*/api/v1/me", () => HttpResponse.error()), http.get("https://files.test/v1/me", () => HttpResponse.error())`,
    /any host and prefix, so it could take the calls of `GET "https:\/\/files\.test\/v1\/me"`/,
  ],
  "a handler that would take the calls of a longer address": [
    `http.get("*/api/v1/me", () => HttpResponse.error()), http.get("*/api/v1/teams/:id/v1/me", () => HttpResponse.error())`,
    /could take the calls of/,
  ],
  "a method read by its name": [
    `http["get"]("*/api/v1/me", () => HttpResponse.error())`,
    /not written `http\.method/,
  ],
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

  const mine = `export const notePage = { items: [] }\n`

  before(() => {
    write("fixtures/notePage.ts", mine)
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
  name: "Grace",
  locale: "fr",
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
    assert.equal(read("fixtures/notePage.ts"), mine)
    succeed("tsc", "--noEmit")
  })

  test("says how much it did, and lists all the rest", () => {
    assert.match(output, /13 of 30 handlers rewritten/)
    const listed = output.match(/^test\/left-.*\n {2}left: /gm)
    assert.equal(listed.length, 30 - 13)
  })
})

describe("lyro-orval exceptions", () => {
  const LIST = "lint-exceptions.json"
  const old = `import { http } from "msw"\n\nexport const handler = http.get("*", () => undefined)\n`

  before(() => {
    for (const file of readdirSync(join(web, "test")))
      if (/^(left|rewritten)-/.test(file)) rmSync(join(web, "test", file))
    commit("base")
    write("test/one.ts", old)
    write("test/two.ts", old)
  })

  const since = () => lyroOrval("exceptions", "--since", "HEAD")

  test("starts with the present ones, in the change that adds its script", () => {
    assert.match(lyroOrval("exceptions").output, /holds 2 exceptions/)
    assert.deepEqual(JSON.parse(read(LIST)), {
      "no-handwritten-handlers": { "test/one.ts": 1, "test/two.ts": 1 },
    })
    succeed("oxlint")
    assert.match(since().output, /Call this from a script of package\.json/)
    write(
      "package.json",
      `{ "scripts": { "lint:exceptions": "lyro-orval exceptions --since HEAD" } }`,
    )
    assert.match(since().output, /The list starts here/)
    commit("start")
  })

  test("only shrinks, and follows a file that moves", () => {
    rmSync(join(web, "test/one.ts"))
    renameSync(join(web, "test/two.ts"), join(web, "test/moved.ts"))
    git("add", ".")
    assert.match(lyroOrval("exceptions").output, /holds 1 exceptions/)
    assert.deepEqual(JSON.parse(read(LIST)), {
      "no-handwritten-handlers": { "test/moved.ts": 1 },
    })
    assert.equal(since().status, 0)

    write("test/new.ts", old)
    const refused = lyroOrval("exceptions")
    assert.equal(refused.status, 1)
    assert.match(
      refused.output,
      /test\/new\.ts has 1 of lyrolab\/no-handwritten-handlers, and may have 0/,
    )
  })

  const addByHand = () =>
    write(
      LIST,
      JSON.stringify({ "no-handwritten-handlers": { "test/new.ts": 1 } }),
    )

  test("refuses one added by hand", () => {
    rmSync(join(web, "test/moved.ts"))
    addByHand()
    assert.equal(run("oxlint").status, 0)
    const { status, output } = since()
    assert.equal(status, 1)
    assert.match(output, /only shrinks/)
  })

  test("goes with the last one, and does not come back", () => {
    rmSync(join(web, "test/new.ts"))
    write(LIST, "{}")
    assert.match(lyroOrval("exceptions").output, /No exception is left/)
    assert.ok(!existsSync(join(web, LIST)))
    assert.equal(since().status, 0)
    commit("done")
    assert.equal(since().status, 0)

    write("test/new.ts", old)
    assert.equal(lyroOrval("exceptions").status, 1)
    addByHand()
    assert.equal(since().status, 1)
  })
})
