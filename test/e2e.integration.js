import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { basename, delimiter, join } from "node:path"
import { after, before, describe, test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"

// Runs the packed `lyro-e2e` in copies of a small app, each with its own environment.

const root = join(import.meta.dirname, "..")
const source = join(import.meta.dirname, "e2e-app")
// Beside the source, where pnpm links packages from its store in place of copying them.
const folder = mkdtempSync(join(import.meta.dirname, ".e2e-"))
const pnpm = process.env.PNPM_BIN ?? "pnpm"
const LEFT_OUT = ["node_modules", ".worker", ".results", "pnpm-lock.yaml"]

const apps = []
let tarball

const createApp = (name) => {
  const app = join(folder, name)
  cpSync(source, app, {
    recursive: true,
    filter: (file) => !LEFT_OUT.includes(basename(file)),
  })
  const file = join(app, "package.json")
  const manifest = JSON.parse(readFileSync(file, "utf8"))
  manifest.devDependencies["@lyrolab/frontend-shared"] = `file:${tarball}`
  delete manifest.scripts["pnpm:devPreinstall"]
  writeFileSync(file, JSON.stringify(manifest))
  execFileSync(pnpm, ["install", "--prefer-offline"], {
    cwd: app,
    stdio: "pipe",
  })
  apps.push(app)

  const command = (name) => join(app, "node_modules/.bin", name)
  const read = (file) => JSON.parse(readFileSync(join(app, file), "utf8"))
  const worker = (...args) =>
    execFileSync(command("worker"), args, { cwd: app, stdio: "pipe" })
  const status = () =>
    JSON.parse(
      spawnSync(command("worker"), ["status", "--json"], { cwd: app }).stdout,
    )
  const start = (state, args, env = {}) => {
    const child = spawn(command("lyro-e2e"), args, {
      cwd: app,
      env: { ...process.env, CI: "", E2E_STATE: state, ...env },
    })
    let output = ""
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => (output += chunk))
    const ended = new Promise((resolve) =>
      child.once("close", (code) => resolve({ code, output })),
    )
    return { child, ended }
  }

  return {
    app,
    worker,
    status,
    start,
    run: (state, ...args) => start(state, args).ended,
    runtime: () => read(".worker/runtime.json"),
    part: (name) => read(`e2e/.results/parts/${name}.json`),
  }
}

const notes = (runtime, init) =>
  fetch(`${runtime().services.backend.url}/api/notes`, init).then((answer) =>
    answer.json(),
  )

const until = async (isSo) => {
  for (const end = Date.now() + 60_000; Date.now() < end; await sleep(100))
    if (await isSo()) return
  assert.fail("It did not happen within a minute")
}

before(() => {
  execFileSync("npm", ["pack", "--pack-destination", folder], {
    cwd: root,
    stdio: "pipe",
  })
  tarball = join(
    folder,
    readdirSync(folder).find((file) => file.endsWith(".tgz")),
  )
})

after(() => {
  for (const app of apps)
    execFileSync(join(app, "node_modules/.bin/worker"), ["down"], { cwd: app })
  if (!process.env.KEEP_TMP) rmSync(folder, { recursive: true, force: true })
})

describe("lyro-e2e", { concurrency: 4 }, () => {
  test("runs the screens and the journeys of a feature, and leaves no environment behind", async () => {
    const { app, run, part, status } = createApp("plain")
    const { code, output } = await run("", "notes")
    assert.equal(code, 0, output)
    assert.match(output, /Screens \| passed \| 2 screens, 0 broken/)
    assert.match(output, /Journeys \| passed \| 3 journeys, 0 failed/)
    const [first] = part("journeys-1").journeys.done
    assert.match(first.title, /dated/, "the clock journey comes first")
    for (const picture of [
      "screens/notes.list.phone.en.png",
      "pictures/notes/one-note.png",
    ])
      assert.ok(existsSync(join(app, "e2e/.results", picture)), picture)
    assert.equal(status().status, "absent")

    const unknown = await run("", "nots")
    assert.equal(unknown.code, 1)
    assert.match(unknown.output, /No feature is named nots. There are notes./)
  })

  test("fails on an answer the contract does not have, save for a server that is down", async () => {
    const { run, part } = createApp("contract")
    for (const [state, code, problem] of [
      ["wrong-field", 1, /broken-contract: .*title/],
      ["undescribed-409", 1, /broken-contract: .*409/],
      ["undescribed-500", 0],
    ]) {
      const result = await run(state, "--screens")
      assert.equal(result.code, code, result.output)
      const { broken } = part("screens").screens
      assert.equal(broken.length, problem ? 1 : 0)
      if (problem) assert.match(broken[0].problems.join(), problem)
    }
  })

  test("runs the journeys after a screen that failed, and reports both", async () => {
    const { code, output } = await createApp("both").run("wrong-field")
    assert.equal(code, 1)
    assert.match(output, /Screens \| failed \| 2 screens, 1 broken/)
    assert.match(output, /Journeys \| passed \| 3 journeys/)
  })

  test("wants screens, unless the project says it has none", async () => {
    const { app, run } = createApp("screenless")
    rmSync(join(app, "e2e/features/notes/screens.ts"))
    const off = await run("screens-off")
    assert.equal(off.code, 0, off.output)
    assert.match(off.output, /Screens \| skipped/)
    assert.match(off.output, /Journeys \| passed/)
    const missing = await run("")
    assert.equal(missing.code, 1)
    assert.match(missing.output, /Screens \| failed/)
    assert.match(missing.output, /Journeys \| passed/)
  })

  test("tries a clock journey again on empty data in CI", async () => {
    const { app, start, part } = createApp("clock")
    const spec = join(app, "e2e/features/notes/journeys.spec.ts")
    const text = readFileSync(spec, "utf8")
    // Fails once, and leaves behind what would make any other try fail.
    writeFileSync(
      spec,
      text.replace(
        "    await request.put(clock(), { data: { now:",
        `    const notes = \`\${serviceOf("backend").url}/api/notes\`
    expect(await (await request.get(notes)).json()).toEqual([])
    await request.post(notes, { data: { title: "Left behind" } })
    const tried = ${JSON.stringify(join(app, "tried"))}
    if (!existsSync(tried)) {
      writeFileSync(tried, "")
      throw new Error("The first try")
    }
    await request.put(clock(), { data: { now:`,
      ) + `\nimport { existsSync, writeFileSync } from "node:fs"\n`,
    )
    const { code, output } = await start("", ["--journeys"], { CI: "1" }).ended
    assert.equal(code, 0, output)
    assert.deepEqual(
      part("journeys-1").journeys.done.map(({ status }) => status),
      ["flaky", "passed", "passed"],
    )
  })
})

describe("lyro-e2e puts the environment back", { concurrency: 4 }, () => {
  for (const [name, stop] of Object.entries({
    "a failed journey": undefined,
    "a Ctrl-C": "SIGINT",
    "a kill": "SIGTERM",
    "a kill -9": "SIGKILL",
  }))
    test(`as it was in development, after ${name}`, async () => {
      const { worker, start, runtime } = createApp(name.replace(/\W/g, "-"))
      worker("up")
      const { id } = runtime()
      const body = JSON.stringify({ title: "Mine" })
      await notes(runtime, { method: "POST", body })

      const { child, ended } = start("journey-failed", ["--journeys"])
      await until(() => {
        const { mode, status } = runtime()
        return mode === "fakes" && status === "running"
      })
      if (stop) child.kill(stop)
      await ended
      await until(() => {
        const { mode, status } = runtime()
        return mode === "development" && status === "running"
      })
      assert.equal(child.exitCode, stop === "SIGKILL" ? null : 1)
      assert.equal(runtime().id, id)
      const [mine] = await notes(runtime)
      assert.equal(mine.title, "Mine")
    })

  test("as it was with fakes, whose data it uses without a clock journey", async () => {
    const { app, worker, run, status } = createApp("fakes")
    const spec = join(app, "e2e/features/notes/journeys.spec.ts")
    const text = readFileSync(spec, "utf8")
    writeFileSync(spec, text.replace("@clock", "@other"))
    worker("up", "--fakes")
    const { id } = status()
    await run("", "--journeys")
    assert.deepEqual([status().mode, status().id], ["fakes", id])
    await run("", "--journeys", "--fresh")
    assert.equal(status().mode, "fakes")
    assert.notEqual(status().id, id)
  })

  test("as it was stopped, with its data", async () => {
    const { app, worker, run, runtime } = createApp("stopped")
    worker("up")
    const { id } = runtime()
    worker("down", "--keep")
    const { code, output } = await run("app-down", "--journeys")
    assert.equal(code, 1)
    assert.match(output, /App \| failed/)
    assert.match(output, /Journeys \| skipped/)
    assert.match(output, /backend exited/)
    const sets = readFileSync(join(app, ".worker/sets.json"), "utf8")
    assert.ok(sets.includes(id), sets)
    worker("up")
    assert.equal(runtime().id, id)
  })
})

describe("lyro-e2e accept", () => {
  test("makes the new pictures of a nightly the references", async () => {
    const { app, start } = createApp("accept")
    const nightly = join(folder, "nightly")
    const changes = join(nightly, "changes/notes")
    mkdirSync(changes, { recursive: true })
    writeFileSync(join(changes, "empty.new.png"), "new")
    writeFileSync(join(changes, "one-note.reference.png"), "old")
    writeFileSync(join(changes, "one-note.new.png"), "changed")
    // Stands in for GitHub's own command.
    const gh = join(folder, "bin/gh")
    mkdirSync(join(folder, "bin"))
    writeFileSync(
      gh,
      `#!/bin/sh\necho "gh $*"\nfor to; do :; done\ncp -r ${nightly}/. "$to"\n`,
    )
    chmodSync(gh, 0o755)
    const PATH = [join(folder, "bin"), process.env.PATH].join(delimiter)
    const run = "https://github.com/someone/notes/actions/runs/42"
    const { code, output } = await start("", ["accept", run, "notes"], { PATH })
      .ended
    assert.equal(code, 0, output)
    assert.match(
      output,
      /gh run download 42 --repo someone\/notes --name e2e-report/,
    )
    const pictures = join(app, "e2e/features/notes/pictures")
    assert.deepEqual(
      ["empty", "one-note"].map((name) =>
        readFileSync(join(pictures, `${name}.png`), "utf8"),
      ),
      ["new", "changed"],
    )
  })
})
