import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

// Checks what the nightly left of each state of the example app: node test/nightly-reports.js <folder>

const folder = process.argv[2]

const STATES = {
  e2e: {
    results: ["passed", "passed", "passed", "passed"],
    report: [
      /2 screens, 0 broken/,
      /4 journeys, 0 failed, 0 passed on the second try \|/,
    ],
  },
  "e2e-screens-off": {
    results: ["passed", "skipped", "passed", "passed"],
    report: [/turned off in e2e\/settings\.ts/],
  },
  "e2e-picture-changed": {
    results: ["passed", "passed", "passed", "changed"],
    report: [
      /1 changed, 0 new/,
      /one-note\.reference\.png.*one-note\.new\.png/,
      /pnpm e2e accept \d+/,
    ],
    files: [
      "changes/notes/one-note.reference.png",
      "changes/notes/one-note.new.png",
      "changes/notes/one-note.difference.png",
    ],
  },
  "e2e-picture-new": {
    results: ["passed", "passed", "passed", "changed"],
    report: [/0 changed, 1 new/, /`empty` is new/],
    files: ["changes/notes/empty.new.png"],
  },
  "e2e-journey-failed": {
    results: ["passed", "passed", "failed", "skipped"],
    report: [
      /4 journeys, 1 failed/,
      /\*\*notes\*\* journey “a note without words is refused”/,
      /`pnpm e2e notes`/,
    ],
    files: ["parts/journeys-1.json", "parts/journeys-2.json"],
  },
  "e2e-account-refused": {
    results: ["passed", "passed", "failed", "skipped"],
    report: [/4 journeys, 1 failed/, /Refused \*\*\*/],
    files: ["logs/journeys-1-journeys/backend.log"],
  },
  "e2e-app-down": {
    results: ["failed", "passed", "skipped", "skipped"],
    report: [/## The app did not run/, /backend exited/],
  },
}

for (const [state, { results, report, files = [] }] of Object.entries(STATES))
  test(state, () => {
    const at = join(folder, `${state}-report`)
    const read = (file) => readFileSync(join(at, file), "utf8")
    assert.equal(
      read("results.txt"),
      ["app", "screens", "journeys", "pictures"]
        .map((name, index) => `${name}=${results[index]}\n`)
        .join(""),
    )
    for (const words of report) assert.match(read("report.md"), words)
    for (const file of files) assert.ok(read(file))
  })

test("the second part has the journey that failed", () => {
  const failed = (part) =>
    JSON.parse(
      readFileSync(
        join(folder, `e2e-journey-failed-report/parts/journeys-${part}.json`),
        "utf8",
      ),
    ).journeys.done.filter(({ status }) => status === "failed").length
  assert.deepEqual([failed(1), failed(2)], [0, 1])
})

const filesOf = (artifact) =>
  readdirSync(join(folder, artifact), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(({ parentPath, name }) => join(parentPath, name))

const assertWithout = (file, secret) => {
  const content = file.endsWith(".zip")
    ? execFileSync("unzip", ["-p", file], { maxBuffer: 2 ** 28 })
    : readFileSync(file)
  assert.equal(content.includes(secret), false, file)
}

test("no file has the key of a paid service", () => {
  const files = filesOf("e2e-journey-failed-report")
  assert.ok(files.some((file) => file.endsWith("trace.zip")))
  for (const file of files) assertWithout(file, "vendor-key-of-the-example")
})

test("no file has the password of the project's account", () => {
  for (const artifact of readdirSync(folder))
    for (const file of filesOf(artifact)) {
      assert.ok(!file.includes("notes-pa55word"), file)
      // Every way to write the password has these letters.
      assertWithout(file, "notes-pa55word")
      if (/^e2e(-account-refused)?-(part|report)/.test(artifact))
        assert.ok(!file.endsWith(".zip"), file)
    }
})
