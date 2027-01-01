import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { wayBack } from "./environment.js"
import { writePicturePage, writeReport } from "./report.js"
import {
  changeFiles,
  journeysPart,
  SCREENS_PART,
  summarize,
  writePart,
  type Journey,
  type PartResult,
} from "./results.js"

let results: string

beforeEach(() => {
  results = mkdtempSync(join(tmpdir(), "results-"))
})

afterEach(() => {
  rmSync(results, { recursive: true, force: true })
})

const journey = (status: Journey["status"], error?: string): Journey => ({
  feature: "notes",
  title: `a ${status} journey`,
  place: "features/notes/journeys.spec.ts:1",
  status,
  ...(error && { error }),
})

const journeys = (
  done: Journey[],
  more: Partial<PartResult["journeys"]> = {},
): PartResult => ({
  journeys: { done, problems: [], compared: true, ...more },
})

const nightly = (parts: PartResult[], screens: PartResult = SCREENS) => {
  writePart(results, SCREENS_PART, screens)
  for (const [index, part] of parts.entries())
    writePart(results, journeysPart(index + 1), part)
  return summarize(results, { screens: true, journeys: [1, 2] })
}

const SCREENS = { screens: { count: 2, broken: [], problems: [] } }

const statuses = ({ app, screens, journeys, pictures }: Summary) => [
  app.status,
  screens.status,
  journeys.status,
  pictures.status,
]
type Summary = ReturnType<typeof summarize>

const savePicture = (name: string, kinds: ("reference" | "now")[]) => {
  const files = changeFiles(results, "notes", name)
  mkdirSync(join(files.now, ".."), { recursive: true })
  for (const kind of kinds) writeFileSync(files[kind], kind)
}

describe("the four results of a nightly", () => {
  it("are told apart", () => {
    const passed = journeys([journey("passed")])
    expect(statuses(nightly([passed, passed]))).toEqual([
      "passed",
      "passed",
      "passed",
      "passed",
    ])
    expect(statuses(nightly([passed, journeys([journey("failed")])]))).toEqual([
      "passed",
      "passed",
      "failed",
      "passed",
    ])
    expect(
      statuses(nightly([passed, journeys([], { appFailure: "No database" })])),
    ).toEqual(["failed", "passed", "passed", "passed"])
    expect(
      statuses(
        nightly([passed, passed], {
          screens: { count: 0, broken: [], problems: [], skipped: "off" },
        }),
      ),
    ).toEqual(["passed", "skipped", "passed", "passed"])
    savePicture("one-note", ["reference", "now"])
    expect(statuses(nightly([passed, passed]))).toEqual([
      "passed",
      "passed",
      "passed",
      "changed",
    ])
  })

  it("say when a part left nothing", () => {
    const summary = summarize(results, { screens: true, journeys: [1] })
    expect(statuses(summary)).toEqual([
      "failed",
      "failed",
      "skipped",
      "skipped",
    ])
  })
})

describe("the report", () => {
  it("lists what failed, by feature, and the commands to run", () => {
    savePicture("one-note", ["reference", "now"])
    savePicture("empty", ["now"])
    const summary = nightly([
      journeys([journey("flaky", "Too slow")]),
      journeys([journey("failed", "No such button\n````\n<b>")]),
    ])
    const report = writeReport(summary, "42")
    for (const words of [
      "**notes** journey “a failed journey”",
      "**notes** journey “a flaky journey”",
      "No such button",
      "`empty` is new",
      "`changes/notes/one-note.reference.png`, then `changes/notes/one-note.new.png`",
      "`pnpm e2e notes`",
      "`pnpm e2e accept 42`",
    ])
      expect(report).toContain(words)
    expect(report).not.toMatch(/^ {2}````\n {2}<b>/m)
    expect(writePicturePage(summary, results)).toContain(
      `data:image/png;base64,${Buffer.from("reference").toString("base64")}`,
    )
  })
})

describe("the way back", () => {
  it.each([
    [{ status: "running", mode: "development" }, "up"],
    [{ status: "running", mode: "fakes" }, "up --fakes"],
    [{ status: "stopped", kept: { development: "a" } }, "down --keep"],
    [{ status: "absent", kept: {} }, "down"],
  ])("from %j is `worker %s`", (status, command) => {
    expect(wayBack(status).join(" ")).toBe(command)
  })
})
