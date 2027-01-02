import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  chmodSync,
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

const runWith = (env, command, ...args) => {
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd: web,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: join(root, "node_modules/.bin") + delimiter + process.env.PATH,
      ...env,
    },
  })
  return { status, output: stdout + stderr }
}

const run = (...command) => runWith({}, ...command)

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
  assert.match(handlers, /"\*\/api\/v1\/notes\/:noteId"/)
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

  git("rm", "--quiet", "--cached", `web/${notes}`)
  git("commit", "--quiet", "--message", "never added")
  git("config", "status.showUntrackedFiles", "no")
  refuses(notes)
  const check = [process.execPath, join(root, "dist/orval/bin.js"), "check"]
  const outside = runWith({ GIT_DIR: join(folder, "nowhere") }, ...check)
  assert.equal(outside.status, 1)
  assert.match(outside.output, /git status failed:\nfatal: not a git repo/)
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
const ID = "note-8"
const path = \`\${API}/notes/\${ID}\`

server.use(
  http.delete(path, () => new HttpResponse(null, { status: 204 })),
  http.get(\`\${API}/notes/\${NOTE.id}\`, () => HttpResponse.error()),
)
`,
    to: [
      `{ noteId: "note-8" }`,
      `getNotesControllerRemoveMockHandler(nothing)`,
      `{ noteId: NOTE.id }`,
    ],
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

/** Handlers whose answer stays, each with the reason it gives. */
const unfinished = {
  "an answer that lacks fields": [
    `http.get(address, () => HttpResponse.json({ id: "1", title: "Milk" } as NoteDto))`,
    /the fixture `note` gives `status`, which this answer leaves out/,
  ],
  "a copy of one": [
    `http.get(address, () => HttpResponse.json(structuredClone({ id: "1" } as NoteDto)))`,
    /which this answer leaves out/,
  ],
  "an answer of a helper": [
    `http.get(address, () => made())`,
    /it is made elsewhere, perhaps not from a fixture/,
  ],
  "a refusal of a helper, which the script cannot be sure of": [
    `http.get(address, () => problem(404))`,
    /it is made elsewhere, perhaps not from a fixture/,
  ],
  "an answer with another status": [
    `getNotesControllerFindMockHandler(respond(202, { id: "1" }))`,
    /Only a refusal .* may say its own/,
  ],
  "a list with another status": [
    `getNotesControllerFindMockHandler(respond(202, [{ id: "1" }]))`,
    /Only a refusal .* may say its own/,
  ],
  "a copy with another status": [
    `getNotesControllerFindMockHandler(() => respond(202, structuredClone({ id: "1" }))())`,
    /Only a refusal .* may say its own/,
  ],
  "a name with another status": [
    `getNotesControllerFindMockHandler(respond(202, saved))`,
    /it is made elsewhere, perhaps not from a fixture/,
  ],
}

/** Handlers it leaves, each with the reason it gives. */
const left = {
  "an address that catches more than the generated one": [
    `http.get("*/v1/me", () => HttpResponse.error())`,
    /no generated handler answers just GET `\*\/v1\/me`/,
  ],
  "an address that catches less than the generated one": [
    `http.get("/api/v1/me", () => HttpResponse.error())`,
    /no generated handler answers just GET `\/api\/v1\/me`/,
  ],
  "an address made of what can change": [
    `...[{ id: "1" }].map((note) => { const path = \`*/api/v1/notes/\${note.id}\`; note.id = "2"; return http.get(path, () => HttpResponse.error()) })`,
    /holds `path`, which may change or is unknown/,
  ],
  "a method read by its name": [
    `http["get"]("*/api/v1/me", () => HttpResponse.error())`,
    /not written `http\.method/,
  ],
  "an address of another company": [
    `http.get("https://files.test/v1/me", () => HttpResponse.json({}))`,
    /no generated handler answers just/,
  ],
  "an address the API does not have": [
    `http.get("*/api/v1/tags", () => HttpResponse.json([]))`,
    /no generated handler answers just GET `\*\/api\/v1\/tags`/,
  ],
  "an address with a part only known later": [
    `...["a", "b"].map((name) => http.get(\`*/api/v1/\${name}\`, () => HttpResponse.json([])))`,
    /holds `name`, which may change or is unknown/,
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

  const scope = "test/scope.test.ts"

  const mine = `export const notePage = { items: [] }\n`

  before(() => {
    write("fixtures/notePage.ts", mine)
    for (const [index, { from }] of Object.values(rewritten).entries())
      write(fileOf("rewritten", index), IMPORTS + from)
    for (const [index, [handler]] of Object.values(unfinished).entries())
      write(
        fileOf("unfinished", index),
        `import { respond } from "@lyrolab/frontend-shared/orval/testing"
import type { NoteDto } from "@/api/generated/model"
import { getNotesControllerFindMockHandler } from "@/api/generated/notes/notes.msw"
${IMPORTS}const address = "*/api/v1/notes/:noteId"
export const saved = { id: "1" }
export const made = () => HttpResponse.json({ id: "1" } as NoteDto)
export const problem = (status: number) => Response.json({ code: "no" }, { status })
server.use(${handler})
`,
      )
    write(
      "test/others.ts",
      `import { http, HttpResponse } from "msw"
export const other = http.get("*/other/v1/me", () => HttpResponse.json("other"))
`,
    )
    write(
      scope,
      `import { expect, it } from "vitest"
import { other } from "./others"
${IMPORTS}it("leaves the calls of another prefix", async () => {
  server.use(http.get("*/api/v1/me", () => HttpResponse.error()), other)
  const answer = await fetch("http://localhost/other/v1/me")
  expect(await answer.json()).toBe("other")
})
`,
    )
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
      // Once with its address, then with the reason.
      const [, , listed] = output.split(`${file}:5  `)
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

  test("a rewritten handler takes no call of another prefix", () => {
    assert.match(read(scope), /getGetMeMockHandler\(networkFailure\)/)
    succeed("vitest", "--run", scope)
  })

  /** The handlers of a group, as the command lists them. */
  const group = (from, title) =>
    from.split(new RegExp(`^${title}.*\n`, "m"))[1].split(/^\S/m)[0]

  test("counts a handler whose answer stays apart, and lists it again the next time", () => {
    const whole = Object.keys(left).length + 1
    // And above, the page of notes and two refusals of a helper. The app has one made elsewhere.
    const parts = Object.keys(unfinished).length + 4
    assert.match(output, new RegExp(`^Generated, .*: ${parts} of `, "m"))
    assert.match(output, new RegExp(`^Left .*: ${whole} of `, "m"))
    const again = lyroOrval("rewrite").output
    for (const [index, [, reason]] of Object.values(unfinished).entries())
      for (const from of [output, again]) {
        const listed = group(from, "Generated").split(
          `\n    ${fileOf("unfinished", index)}:`,
        )[1]
        assert.match(listed.split("\n")[0], reason)
      }
    const totals = (from) => from.match(/\d+ of \d+ handlers$/gm)
    assert.deepEqual(totals(again), totals(output))
  })
})

describe("lyro-orval rewrite, of one file", () => {
  test("lists an answer written outside of its handler, and calls nothing of its file done", () => {
    const loose = "test/loose.ts"
    write(
      loose,
      `import { respond } from "@lyrolab/frontend-shared/orval/testing"
import { getNotesControllerFindMockHandler } from "@/api/generated/notes/notes.msw"
${IMPORTS}
server.use(http.get("*/api/v1/me", () => HttpResponse.error()))
const accepted = respond(202, { id: "1" })
server.use(getNotesControllerFindMockHandler(accepted))
`,
    )
    const result = lyroOrval("rewrite", loose)
    rmSync(join(web, loose))
    assert.match(result.output, /^Done: 0 of 2 /m)
    assert.match(result.output, /^Generated, .*: 2 of 2 /m)
    const line = 5 + IMPORTS.split("\n").length - 1
    assert.ok(
      result.output
        .split("Outside of any handler, left to move: 1\n")[1]
        ?.startsWith(`  ${loose}:${line}  Do not write an answer here.`),
      result.output,
    )
  })

  test("leaves a file it has nothing to change in as it is, to the byte", () => {
    const plain = "test/plain.ts"
    const text = `export const plain  =  "no import, and not formatted"`
    write(plain, text)
    assert.equal(lyroOrval("rewrite", plain).status, 0)
    assert.equal(read(plain), text)
    rmSync(join(web, plain))
  })

  test("does not take a comment that disables nothing for an answer", () => {
    const unused = "test/unused.ts"
    write(
      unused,
      `// oxlint-disable-next-line no-debugger\n${IMPORTS}server.use(http.get("*/api/v1/me", () => HttpResponse.error()))\n`,
    )
    // The real one, told to report such comments.
    const oxlint = "node_modules/.bin/oxlint"
    write(
      oxlint,
      `#!/bin/sh\nexec "${join(root, "node_modules/.bin/oxlint")}" --report-unused-disable-directives "$@"\n`,
    )
    chmodSync(join(web, oxlint), 0o755)
    const { output } = lyroOrval("rewrite", unused)
    rmSync(join(web, oxlint))
    rmSync(join(web, unused))
    assert.match(output, /^Done: 1 of 1 /m)
    assert.doesNotMatch(output, /Outside of any handler/)
  })

  test("stops before it writes when Oxlint cannot read a file, or fails", () => {
    const broken = "test/broken.ts"
    const handler = `${IMPORTS}server.use(http.get("*/api/v1/me", () => HttpResponse.error()))\n`
    const stops = (text, reason) => {
      write(broken, text)
      const result = lyroOrval("rewrite", broken)
      assert.equal(result.status, 1, result.output)
      assert.match(result.output, reason)
      assert.doesNotMatch(result.output, /Done/)
      assert.equal(read(broken), text)
    }
    stops(`${handler}const = 1\n`, /test\/broken\.ts: Unexpected token/)

    // In place of the real one, which is further up.
    const oxlint = "node_modules/.bin/oxlint"
    write(oxlint, `#!/bin/sh\necho '{ "diagnostics": [] }'\nexit 2\n`)
    chmodSync(join(web, oxlint), 0o755)
    stops(handler, /oxlint stopped with code 2/)
    rmSync(join(web, oxlint))
    rmSync(join(web, broken))
  })
})

describe("lyro-orval exceptions", () => {
  const LIST = "lint-exceptions.json"
  const old = `import { http } from "msw"\n\nexport const handler = http.get("*", () => undefined)\n`

  before(() => {
    for (const file of readdirSync(join(web, "test")))
      if (/^(left|rewritten|unfinished)-|^(others|scope)\./.test(file))
        rmSync(join(web, "test", file))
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

  test("counts an old file once, when it moves and comes back", () => {
    rmSync(join(web, "test/new.ts"))
    commit("moved")
    renameSync(join(web, "test/moved.ts"), join(web, "test/again.ts"))
    git("add", ".")
    write("test/moved.ts", old)
    assert.equal(lyroOrval("exceptions").status, 1)
    const counts = { "test/again.ts": 1, "test/moved.ts": 1 }
    write(LIST, JSON.stringify({ "no-handwritten-handlers": counts }))
    assert.match(since().output, /moved\.ts has 1 .*, and may have 0/)
    git("rm", "--quiet", "--force", "web/test/again.ts")
    git("checkout", "HEAD", "--", ".")
    write("test/new.ts", old)
  })

  test("gives an answer the place of a handler that went, and no other", () => {
    const answer = `getGetMeMockHandler({ name: "Ada", locale: "en" })`
    const answered = `import { getGetMeMockHandler } from "@/api/generated/me/me.msw"\n\nexport const answer = ${answer}\n`
    rmSync(join(web, "test/new.ts"))
    write("test/moved.ts", answered)
    assert.match(lyroOrval("exceptions").output, /holds 1 exceptions/)
    assert.equal(since().status, 0)
    succeed("oxlint")
    const refuses = (text, reason) => {
      git("checkout", "HEAD", "--", `web/${LIST}`)
      write("test/moved.ts", text)
      assert.match(lyroOrval("exceptions").output, reason)
    }
    refuses(
      `${answered}export const more = ${answer}\n`,
      /moved\.ts has 2 of lyrolab\/answers-from-fixtures, and may have 1/,
    )
    refuses(
      `${old}${answered}`,
      /moved\.ts has 1 of lyrolab\/answers-from-fixtures, and may have 0/,
    )
    write("test/new.ts", answered)
    assert.match(lyroOrval("exceptions").output, /new\.ts has 1 .* have 0/)
    git("checkout", "HEAD", "--", ".")
    write("test/new.ts", old)
  })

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
