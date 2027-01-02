import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import {
  chmodSync,
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { basename, delimiter, join, relative } from "node:path"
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
import { appendFileSync, existsSync, writeFileSync } from "node:fs"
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

const workflow = readFileSync(
  join(root, ".github/workflows/reusable-nightly.yml"),
  "utf8",
)

/** What the nightly uploads of these results when it has `E2E_ENV`. */
const uploadedFrom = (results) =>
  /path: &found \|\n((?: {12}.+\n)+)/
    .exec(workflow)[1]
    .trim()
    .split("\n")
    .filter((path) => !path.includes("{{ !secrets.E2E_ENV && "))
    .flatMap((path) =>
      globSync(`${path.trim().replace("${{ env.RESULTS }}", results)}/**/*.*`),
    )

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
    /** Puts a script in place of `worker`, beside the real one. */
    replaceWorker: (script) => {
      renameSync(command("worker"), command("real-worker"))
      writeFileSync(command("worker"), `#!/bin/sh\n${script}`)
      chmodSync(command("worker"), 0o755)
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
  for (const app of apps) {
    const [command] = globSync(
      join(app, "node_modules/.bin/{real-,}worker"),
    ).toSorted()
    execFileSync(command, ["down"], { cwd: app })
  }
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
})

describe("the pages of the journeys", () => {
  test("wait for the scripts of a page, and for nothing else", async () => {
    const { write, run, part } = createApp("page-load")
    write(`
      const open = async (page, load, script) => {
        await page.route("**/page?*", (route) =>
          route.fulfill({ contentType: "text/html", body: "<body><script>" + script + "</script>" }))
        const start = performance.now()
        await load()
        return performance.now() - start
      }
      const first = 'import("/3.js")'
      const serveModules = (page) => page.route(/\\/\\d\\.js$/, async (route) => {
        const left = Number(new URL(route.request().url()).pathname[1])
        await sleep(700)
        await route.fulfill({
          contentType: "text/javascript",
          body: left ? 'import("/' + (left - 1) + '.js")' : 'document.body.append("Loaded")',
        })
      })
      const expectLoaded = (page) => expect(page.getByText("Loaded")).toBeVisible({ timeout: 100 })

      test("modules imported one after the other", async ({ page }) => {
        await serveModules(page)
        await open(page, () => page.goto("/page?"), first)
        await expectLoaded(page)
        await page.reload()
        await expectLoaded(page)
      })
      test("a first module asked after the load", async ({ page }) => {
        await serveModules(page)
        const late = 'addEventListener("load", () => setTimeout(() => import("/0.js"), 200))'
        await open(page, () => page.goto("/page?"), late)
        await expectLoaded(page)
      })
      test("a module the page asks for before its first script", async ({ page }) => {
        await page.route("**/early.js", async (route) => {
          await sleep(1500)
          await route.fulfill({ contentType: "text/javascript", body: 'document.body.append("Loaded")' })
        })
        await page.route("**/early", (route) => route.fulfill({
          contentType: "text/html",
          body: '<link rel="modulepreload" href="/early.js"><body><script>' +
            'addEventListener("load", () => setTimeout(() => import("/early.js"), 100))</script>',
        }))
        await page.goto("/early")
        await expectLoaded(page)
      })
      test("a module that outlasts a change of address", async ({ page }) => {
        await serveModules(page)
        const moved = 'setTimeout(() => history.pushState(null, "", "/moved"), 300)'
        await open(page, () => page.goto("/page?"), 'import("/0.js");' + moved)
        await expectLoaded(page)
        expect(new URL(page.url()).pathname).toBe("/moved")
      })
      test("a call that never ends", async ({ page }) => {
        await page.route("**/never", () => {})
        expect(await open(page, () => page.goto("/page?"), 'fetch("/never")')).toBeLessThan(5000)
      })
      test("a script an empty page interrupts", async ({ page }) => {
        await page.route("**/never.js", () => {})
        await open(page, () => page.goto("/page?"), "")
        await page.evaluate(() => void import("/never.js").catch(() => {}))
        const start = performance.now()
        await page.goto("about:blank")
        expect(performance.now() - start).toBeLessThan(5000)
      })
      test("a script an earlier page left", async ({ page }) => {
        await page.route("**/never.js", () => {})
        const leave = async () => {
          const left = page.waitForRequest("**/never.js")
          await Promise.all([left.then(() => page.evaluate(() => { location.href = "/" })), page.goto("/page?")])
        }
        expect(await open(page, leave, 'import("/never.js")')).toBeLessThan(5000)
      })
    `)
    const { code, output } = await run("", "--journeys")
    assert.equal(code, 0, output)
    const statuses = Object.values(statusesOf(part("journeys-1")))
    assert.deepEqual(statuses, Array(7).fill("passed"))
  })
})

describe("the journeys of lyro-e2e, as Playwright and GitHub have them", () => {
  test("run once each, whatever their names and groups", async () => {
    const { app, write, run, part } = createApp("identity")
    const ran = join(app, "ran")
    const journeys = `
      const tell = (what) => appendFileSync(${JSON.stringify(ran)}, what + "\\n")
      test("notes", () => tell("ordinary"))
      test("  a › b\\n", () => tell("ordinary"))
      test.describe("notes", () => {
        test.beforeAll(() => tell("clock hook"))
        test("moves it", clock, () => tell("clock"))
      })
      test.describe(() => {
        test.beforeAll(() => tell("ordinary hook"))
        test("in a group without a name", () => tell("ordinary"))
      })
    `
    write(journeys)
    write(journeys, "inbox › archive")
    const { code, output } = await run("", "--journeys")
    assert.equal(code, 0, output)
    const { planned, done } = part("journeys-1").journeys
    assert.deepEqual(
      done.map(({ feature, status }) => `${feature}: ${status}`).toSorted(),
      [
        ...Array(4).fill("inbox › archive: passed"),
        ...Array(4).fill("notes: passed"),
      ],
    )
    assert.deepEqual(done.map(({ id }) => id).toSorted(), planned.toSorted())
    const told = readFileSync(ran, "utf8").trim().split("\n")
    assert.deepEqual(told.slice(0, 4), [
      "clock hook",
      "clock",
      "clock hook",
      "clock",
    ])
    assert.deepEqual(told.slice(4).toSorted(), [
      ...Array(6).fill("ordinary"),
      ...Array(2).fill("ordinary hook"),
    ])
  })

  test("have what E2E_ENV holds, which the log and the published files do not show", async () => {
    const { start, app } = createApp("credentials")
    const password = 'notes-pa55word "of/the" $(id)'
    const env = {
      E2E_ENV: `# The reader\nNOTES_PASSWORD='${password}'\n`,
      GITHUB_ACTIONS: "true",
    }
    writeFileSync(
      join(app, "e2e/settings.ts"),
      `console.log("Settings have " + process.env.NOTES_PASSWORD + (process.env.E2E_ENV ?? ""))
      export default {}`,
    )
    const passed = await start("", ["--journeys"], env).ended
    assert.equal(passed.code, 0, passed.output)
    const [masks] = passed.output.split("Settings have")
    assert.ok(masks.includes(`::add-mask::${password}\n`), passed.output)
    assert.match(passed.output, /4 journeys, 0 failed.*second try \|/)

    const { code } = await start("account-refused", ["--journeys"], env).ended
    assert.equal(code, 1)
    // Every way to write the password has these letters.
    const shows = (file) =>
      readFileSync(file, "utf8").includes("notes-pa55word")
    const results = join(app, "e2e/.results")
    assert.ok(shows(join(results, "journeys/journeys-1-journeys.json")))
    const files = uploadedFrom(results)
    const texts = files.map((file) => readFileSync(file, "utf8")).join("")
    assert.match(texts, /Refused \*\*\*/)
    assert.match(texts, /Refused \?password=\*\*\*/)
    assert.deepEqual(files.filter(shows), [])
  })
})

describe("the nightly of lyro-e2e", { concurrency: 4 }, () => {
  test("hides what E2E_ENV holds before pnpm can run a script of the project", () => {
    const { app } = createApp("scripts")
    const bin = join(app, "bin")
    mkdirSync(bin)
    writeFileSync(join(bin, "pnpm"), `#!/bin/sh\necho "pnpm has $E2E_ENV"`)
    chmodSync(join(bin, "pnpm"), 0o755)
    const [, step] =
      /name: Run the journeys\n[^]+?run: \|\s*([^]+?)\n {8}env:/.exec(workflow)
    const { status, stdout, stderr } = spawnSync(
      "bash",
      ["-eo", "pipefail", "-c", step],
      {
        cwd: app,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          SCRIPT: "e2e",
          PART: "1/1",
          GITHUB_ACTIONS: "true",
          E2E_ENV: "NOTES_PASSWORD=notes-pa55word",
        },
      },
    )
    assert.equal(status, 0, stderr)
    const [before, after] = stdout.split("pnpm has NOTES_PASSWORD")
    assert.ok(after, stdout)
    assert.match(before, /^::add-mask::notes-pa55word$/m)
  })

  test("gives no file a name that has what E2E_ENV holds", async () => {
    const { app, write, start, part } = createApp("published-names")
    // Runs what the image would run, on this machine.
    const bin = join(app, "bin")
    mkdirSync(bin)
    writeFileSync(
      join(bin, "docker"),
      `#!/bin/sh
      [ "$1" = info ] && exit
      until case "$1" in mcr*) true;; *) false;; esac; do shift; done
      shift
      exec "$@"`,
    )
    chmodSync(join(bin, "docker"), 0o755)
    const pictures = `
      import { picture } from "@lyrolab/frontend-shared/journeys"
      test("plain", ({ page }) => picture(page, "plain"))
      test("named", ({ page }) => picture(page, "signed-in-" + process.env.NOTES_USER))
      test("no name", ({ page }) => picture(page, process.env.NOTES_USER + "!"))
    `
    write(pictures)
    write(pictures, "of-Backend")
    // The name of a service, which its log has too.
    const { code, output } = await start("", ["--journeys", "--nightly"], {
      PATH: [bin, process.env.PATH].join(delimiter),
      E2E_ENV: "NOTES_USER=backend",
    }).ended
    assert.equal(code, 1, output)
    const { done } = part("journeys-1").journeys
    assert.equal(done.filter(({ status }) => status === "passed").length, 1)
    const failed = done.filter(({ status }) => status === "failed")
    assert.equal(failed.length, 5)
    for (const { error } of failed)
      assert.match(error, /has the value of NOTES_USER in it/)
    const results = join(app, "e2e/.results")
    const files = uploadedFrom(results).map((file) => relative(results, file))
    assert.ok(files.includes("changes/notes/plain.new.png"), files.join())
    assert.equal(
      files.filter((file) => /^logs.+\/\d+\.log$/.test(file)).length,
      1,
    )
    assert.deepEqual(
      files.filter((file) => /backend/i.test(file)),
      [],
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
})

describe("lyro-e2e cleans up", { concurrency: 4 }, () => {
  for (const before of ["absent", "stopped", "running", "fakes"])
    test(`and never the development started as it cleans up, from ${before}`, async () => {
      const { app, write, worker, run, runtime, replaceWorker } = createApp(
        `race-${before}`,
      )
      if (before === "fakes") worker("up", "--fakes")
      else if (before !== "absent") worker("up")
      if (before === "stopped") worker("down", "--keep")
      const race = join(app, "race")
      const raced = join(app, "raced.json")
      replaceWorker(`
        real="$(dirname "$0")/real-worker"
        if [ "$1" != status ] && [ -e "${race}" ]; then
          rm "${race}"
          "$real" up
          "$real" status --json > "${raced}"
        fi
        exec "$real" "$@"
      `)
      write(
        `test("is the last", clock, () => writeFileSync(${JSON.stringify(race)}, ""))`,
      )
      const { code, output } = await run("", "--journeys")
      assert.equal(code, 0, output)
      const { id } = JSON.parse(readFileSync(raced, "utf8"))
      const { mode, status } = runtime()
      assert.deepEqual(
        [mode, status, runtime().id],
        ["development", "running", id],
      )
    })

  for (const [version, kept, commands] of [
    ["2.0", undefined, []],
    ["2.1", {}, ["down --fakes"]],
  ])
    test(`and refuses a worker-env ${version}, which cannot remove the fakes alone`, async () => {
      const { app, run, replaceWorker } = createApp(`worker-${version}`)
      const asked = join(app, "asked")
      writeFileSync(asked, "")
      const status = { status: "running", mode: "development", kept }
      replaceWorker(`
        if [ "$1" = status ]; then echo '${JSON.stringify(status)}'; exit; fi
        echo "$*" >> "${asked}"
        echo "Unknown option --fakes" >&2
        exit 1
      `)
      const { code, output } = await run("", "--journeys")
      assert.equal(code, 1, output)
      assert.match(output, /comes with @lyrolab\/worker-env 2\.2/)
      assert.deepEqual(
        readFileSync(asked, "utf8").split("\n").filter(Boolean),
        commands,
      )
    })

  for (const [when, more, app, done] of [
    ["at the end", "", "passed", ["passed"]],
    ["between two journeys", `test("after", () => {})`, "failed", ["passed"]],
  ])
    test(`and tells a removal that takes too long ${when} from a failed journey`, async () => {
      const {
        app: folder,
        write,
        run,
        part,
        replaceWorker,
      } = createApp(`slow-${app}`)
      const slow = join(folder, "slow")
      const stuck = join(folder, "stuck")
      replaceWorker(`
        if [ "$1" = status ] && [ -e "${stuck}" ]; then
          echo '{"status":"stopping","mode":"fakes","kept":{}}'
        elif [ "$1" != status ] && [ -e "${slow}" ]; then
          touch "${stuck}"
          echo "Waited 60 seconds for the removal, which goes on" >&2
          exit 1
        else exec "$(dirname "$0")/real-worker" "$@"; fi
      `)
      write(
        `test("is green", clock, () => writeFileSync(${JSON.stringify(slow)}, ""))
        ${more}`,
      )
      const { code, output } = await run("", "--journeys")
      assert.equal(code, 2, output)
      assert.match(output, new RegExp(`App \\| ${app}`))
      assert.match(output, /Waited 60 seconds for the removal/)
      assert.match(output, /This brings it back:\n.+worker" down --fakes/)
      const { journeys } = part("journeys-1")
      assert.deepEqual(
        journeys.done.map(({ status }) => status),
        done,
      )
      if (more) assert.match(journeys.appFailure, /Waited 60 seconds/)
    })

  test("without the fakes whose date a journey moved", async () => {
    const { app, write, worker, start, status } = createApp("date")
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
    const { code, output } = await ended
    assert.equal(code, 2)
    assert.match(output, /`worker up --fakes` starts new ones/)
    assert.deepEqual([status().status, status().kept], ["absent", {}])
  })
})

describe("lyro-e2e leaves the environment", { concurrency: 4 }, () => {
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
