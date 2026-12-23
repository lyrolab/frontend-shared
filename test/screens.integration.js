import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"

// Runs the built command on a small app: its real build, a browser and mocked answers.

const app = join(import.meta.dirname, "screens-app")
const bin = join(import.meta.dirname, "../dist/screens/bin.js")
const out = mkdtempSync(join(tmpdir(), "screens-"))

const capture = (folder, ...args) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [bin, ...args, "--out", join(out, folder), "--jobs", "2"],
    { cwd: app, encoding: "utf8", env: { ...process.env, INIT_CWD: "" } },
  )
  assert.ok(stdout.includes("screens,"), `no report:\n${stdout}\n${stderr}`)
  const report = JSON.parse(
    readFileSync(join(out, folder, "report.json"), "utf8"),
  )
  return {
    status,
    stdout,
    report,
    shot: (id) => report.shots.find((shot) => shot.id === id),
  }
}

let all

before(() => {
  all = capture("all")
})

after(() => {
  rmSync(out, { recursive: true, force: true })
  rmSync(join(app, ".screens"), { recursive: true, force: true })
})

test("each state is captured without a problem", () => {
  const ids = all.report.shots
    .filter(({ section }) => section === "notes")
    .map(({ id, problems, file }) => [id, problems, file !== null])
  assert.deepEqual(ids, [
    ["notes.full.phone.en", [], true],
    ["notes.full.phone.en.dark", [], true],
    ["notes.full.desktop.en", [], true],
    ["notes.full.desktop.en.dark", [], true],
    ["notes.sheet.phone.en", [], true],
    ["notes.long.phone.en", [], true],
    ["notes.offline.phone.en", [], true],
    ["notes.loading.phone.en", [], true],
    ["notes.error.phone.en", [], true],
  ])
})

test("the page runs as its members would see it, signed in, on the day and the device asked for", () => {
  const { text } = all.shot("notes.full.phone.en")
  for (const words of [
    "Alice on app.localhost",
    "HELLO",
    "Touch",
    "2026-10-30T09:00:00.000Z",
    "Production",
    "Buy milk",
  ])
    assert.ok(text.includes(words), `no "${words}" in:\n${text}`)
  assert.match(all.shot("notes.full.desktop.en").text, /Mouse/)
  assert.match(all.shot("notes.sheet.phone.en").text, /Late hint/)
})

test("a theme is what the system asks for and what the app stored", () => {
  assert.match(all.shot("notes.full.phone.en").text, /light, stored: none/)
  assert.match(all.shot("notes.full.phone.en.dark").text, /dark, stored: dark/)
  assert.ok(all.report.sheets.includes("sheet.notes.phone.en.dark.png"))
})

test("a scenario leaves nothing behind for the next", () => {
  for (const { id, text } of all.report.shots)
    assert.ok(!text.includes("left=behind"), id)
})

test("a page taller than the screen also has its whole picture", () => {
  assert.equal(
    all.shot("notes.long.phone.en").fullFile,
    "notes.long.phone.en.full.png",
  )
  assert.equal(all.shot("notes.full.phone.en").fullFile, null)
})

test("an option nobody knows stops the run", () => {
  for (const option of [
    ["--jobs", "0"],
    ["--languages", "xx"],
    ["--themes", "sepia"],
  ]) {
    const { status } = spawnSync(process.execPath, [bin, ...option], {
      cwd: app,
    })
    assert.equal(status, 1, option.join(" "))
  }
})

test("a picture that does not show its scenario fails the run", () => {
  const kinds = (name) =>
    all.shot(`mistakes.${name}.phone.en`).problems.map(({ kind }) => kind)
  assert.deepEqual(kinds("hidden-error"), ["unexpected-error"])
  assert.deepEqual(kinds("no-error"), ["missing-state"])
  assert.deepEqual(kinds("no-control"), ["scenario-failed"])
  assert.deepEqual(kinds("wrong-shape"), ["wrong-mock", "crashed"])
  assert.deepEqual(kinds("crashed"), ["crashed"])
  assert.deepEqual(kinds("blank"), ["not-settled", "blank"])
  assert.deepEqual(kinds("unmocked").toSorted(), [
    "missing-file",
    "outside-call",
    "unmocked-call",
  ])
  assert.equal(all.status, 1)
})

test("coverage names the routes, sheets and components nobody shows", () => {
  const { routes, sheets, components } = all.report.coverage
  assert.deepEqual(routes.missing, ["/archive"])
  assert.deepEqual(sheets, { total: 1, missing: [] })
  assert.deepEqual(components.missing, ["UnusedPanel"])
})

test("a second run is the same to the pixel, and a filter keeps only its screens", () => {
  const again = capture(
    "again",
    "notes",
    "--no-build",
    "--compare",
    join(out, "all"),
  )
  assert.equal(again.status, 0)
  assert.deepEqual(again.report.changes, {
    changed: [],
    added: [],
    removed: [],
    same: 9,
  })
})
