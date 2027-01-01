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

/** What the journeys written here can use. */
const IMPORTS = `
import { expect, serviceOf, test } from "@lyrolab/frontend-shared/journeys"
import { existsSync, writeFileSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"

const api = (path) => serviceOf("backend").url + path
const moveTo = (now) => fetch(api("/api/clock"), { method: "PUT", body: JSON.stringify({ now }) })
const yearOfANote = async () => {
  const body = JSON.stringify({ title: "Now" })
  const answer = await fetch(api("/api/notes"), { method: "POST", body })
  return Number((await answer.json()).writtenOn.slice(0, 4))
}
const thisYear = new Date().getFullYear()
const clock = { tag: "@clock" }
`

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
    /** Replaces the journeys of the app. */
    write: (journeys, feature = "notes") => {
      const home = join(app, "e2e/features", feature)
      mkdirSync(home, { recursive: true })
      writeFileSync(join(home, "journeys.spec.ts"), IMPORTS + journeys)
    },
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
    assert.match(
      output,
      /Journeys \| passed \| 4 journeys, 0 failed.* 1 skipped/,
    )
    const [first] = part("journeys-1").journeys.done
    assert.match(first.title, /dated/, "the clock journey comes first")
    for (const picture of [
      "screens/notes.list.phone.en.png",
      "pictures/notes/one-note.png",
    ])
      assert.ok(existsSync(join(app, "e2e/.results", picture)), picture)
    assert.equal(status().status, "absent")

    const unknown = await run("", "nots")
    assert.equal(unknown.code, 2)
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
    assert.match(output, /Journeys \| passed \| 4 journeys/)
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
    const asked = await run("", "notes", "--screens")
    assert.equal(asked.code, 1, asked.output)
    assert.match(asked.output, /Screens \| failed/)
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
      ["flaky", "passed", "passed", "skipped"],
    )
  })
})

const statusesOf = ({ journeys }) =>
  Object.fromEntries(journeys.done.map(({ title, status }) => [title, status]))

describe("the journeys of lyro-e2e", { concurrency: 4 }, () => {
  test("that move the clock each start on the real date", async () => {
    const { write, run, start, part } = createApp("dates")
    write(`
      test("one moves it and fails", clock, async () => {
        await moveTo("2031-02-03")
        throw new Error("It stays there")
      })
      test("another sees today", clock, async () => {
        expect(await yearOfANote()).toBe(thisYear)
      })
      test("so do the others", async () => {
        expect(await yearOfANote()).toBe(thisYear)
      })
    `)
    const expected = {
      "one moves it and fails": "failed",
      "another sees today": "passed",
      "so do the others": "passed",
    }
    await run("", "--journeys")
    assert.deepEqual(statusesOf(part("journeys-1")), expected)
    await start("", ["--journeys"], { CI: "1" }).ended
    assert.deepEqual(statusesOf(part("journeys-1")), expected)
  })

  test("that fail stay failed unless they then pass", async () => {
    const { app, write, start, part } = createApp("retries")
    write(`
      for (const name of ["one", "two"]) test(name, clock, () => expect(name).toBe("one"))
      const failThenSkip = (name) => {
        const tried = ${JSON.stringify(app)} + "/" + name
        test.skip(existsSync(tried))
        writeFileSync(tried, "")
        throw new Error("The first try")
      }
      test("skipped later, with the clock", clock, () => failThenSkip("clock"))
      test("skipped later", () => failThenSkip("other"))
    `)
    const { code } = await start("", ["--journeys"], { CI: "1" }).ended
    assert.equal(code, 1)
    assert.deepEqual(statusesOf(part("journeys-1")), {
      one: "passed",
      two: "failed",
      "skipped later, with the clock": "failed",
      "skipped later": "failed",
    })
  })

  test("that were planned all have a result", async () => {
    const { write, run, part } = createApp("planned")
    write(`
      test("there", () => {})
      if (process.argv.includes("--list")) test("gone", () => {})
    `)
    const gone = await run("", "--journeys")
    assert.equal(gone.code, 1, gone.output)
    assert.match(gone.output, /It was planned, and did not run/)
    assert.deepEqual(statusesOf(part("journeys-1")), {
      there: "passed",
      gone: "failed",
    })

    for (const [journeys, problem] of [
      [`test.skip("later", () => {})`, /every one is skipped/],
      [`api("")`, /call it inside a test or a fixture/],
      [`test("a › b", () => {})`, /Playwright cannot be asked for “a › b”/],
    ]) {
      write(journeys)
      const { code, output } = await run("", "--journeys")
      assert.equal(code, 1, output)
      assert.match(output, problem)
      assert.match(output, /Journeys \| failed/)
    }
  })

  test("are those of the folder that is named, and no other", async () => {
    const { write, run, part } = createApp("names")
    write(`test("asked", () => {})`, "notes.v2")
    write(`test("not asked", () => {})`, "notesXv2")
    write(`throw new Error("not loaded")`, "notes.v2x")
    const { code, output } = await run("", "--journeys", "notes.v2")
    assert.equal(code, 0, output)
    assert.deepEqual(statusesOf(part("journeys-1")), { asked: "passed" })
  })

  test("have what E2E_ENV holds, which no report shows", async () => {
    const { write, start, app } = createApp("credentials")
    const env = {
      E2E_ENV: "# The reader\nNOTES_PASSWORD='pa55word $(id)'\n",
      GITHUB_ACTIONS: "true",
    }
    const passed = await start("", ["--journeys"], env).ended
    assert.equal(passed.code, 0, passed.output)
    assert.match(passed.output, /^::add-mask::pa55word \$\(id\)$/m)
    assert.match(passed.output, /4 journeys, 0 failed.*second try \|/)

    write(
      `test("one tells it", () => { throw new Error("Not " + process.env.NOTES_PASSWORD) })`,
    )
    const { code } = await start("", ["--journeys"], env).ended
    assert.equal(code, 1)
    const told = readFileSync(
      join(app, "e2e/.results/parts/journeys-1.json"),
      "utf8",
    )
    assert.match(told, /Not \*\*\*/)
    assert.doesNotMatch(told, /pa55word/)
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
      assert.equal(child.exitCode, stop === "SIGKILL" ? null : stop ? 2 : 1)
      assert.equal(runtime().id, id)
      const [mine] = await notes(runtime)
      assert.equal(mine.title, "Mine")
    })

  for (const keeps of [false, true])
    test(`but leaves the development someone else ${keeps ? "started and stopped" : "starts"} during the run`, async () => {
      const { app, write, worker, start, runtime, status } = createApp(
        `someone-else-${keeps}`,
      )
      write(`
        test("waits", async () => {
          writeFileSync(${JSON.stringify(join(app, "waiting"))}, "")
          while (!existsSync(${JSON.stringify(join(app, "go"))})) await sleep(100)
        })
      `)
      const { ended } = start("", ["--journeys"])
      await until(() => existsSync(join(app, "waiting")))
      worker("up")
      const { id } = runtime()
      const body = JSON.stringify({ title: "Mine" })
      await notes(runtime, { method: "POST", body })
      if (keeps) worker("down", "--keep")
      writeFileSync(join(app, "go"), "")
      const { code, output } = await ended
      assert.equal(code, 1, output)
      assert.match(output, /App \| failed/)
      assert.match(output, /it stays as it is now/)
      if (keeps) {
        assert.equal(status().kept.development, id)
        worker("up")
      }
      assert.deepEqual([runtime().mode, runtime().id], ["development", id])
      const [mine] = await notes(runtime)
      assert.equal(mine.title, "Mine")
    })

  test("as it was in development, without what broke the journeys", async () => {
    const { app, worker, run, start, runtime, part } = createApp("broken")
    worker("up")
    const { id } = runtime()
    const isBack = () => {
      assert.equal(runtime().status, "running")
      assert.deepEqual([runtime().mode, runtime().id], ["development", id])
    }
    const broken = await run("app-down", "--journeys")
    assert.equal(broken.code, 1, broken.output)
    isBack()

    const config = join(app, "worker.config.mjs")
    const text = readFileSync(config, "utf8")
    writeFileSync(config, text.replace("E2E_STATE", "STATE"))
    const given = { E2E_ENV: "STATE=app-down" }
    assert.equal((await start("", ["--journeys"], given).ended).code, 1)
    isBack()

    // The variable of the shell breaks the way back too.
    const { code, output } = await start("", ["--journeys"], {
      STATE: "app-down",
    }).ended
    assert.equal(code, 2, output)
    assert.equal(part("journeys-1").finished, true)
    assert.match(part("journeys-1").journeys.appFailure, /backend exited/)
    assert.match(output, /App \| failed/)
    const [, command] = /This brings it back:\n(.+)/.exec(output)
    execFileSync("sh", ["-c", command], { stdio: "pipe" })
    isBack()
  })

  test("as it was with fakes, on the real date", async () => {
    const { app, write, worker, start, runtime } = createApp("date")
    worker("up", "--fakes")
    write(`
      test("moves it, and waits", clock, async () => {
        await moveTo("2031-02-03")
        writeFileSync(${JSON.stringify(join(app, "moved"))}, "")
        await sleep(30_000)
      })
    `)
    const { child, ended } = start("", ["--journeys"])
    await until(() => existsSync(join(app, "moved")))
    child.kill("SIGINT")
    assert.equal((await ended).code, 2)
    assert.deepEqual([runtime().mode, runtime().status], ["fakes", "running"])
    const body = JSON.stringify({ title: "Now" })
    const { writtenOn } = await notes(runtime, { method: "POST", body })
    assert.equal(writtenOn.slice(0, 4), String(new Date().getFullYear()))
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
