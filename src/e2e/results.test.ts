import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest"
import { hideCredentials, takeCredentials } from "./credentials.js"
import { statusOf } from "../journeys/reporter.js"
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
  id: `a ${status} journey`,
  feature: "notes",
  title: `a ${status} journey`,
  place: "features/notes/journeys.spec.ts:1",
  movesClock: false,
  status,
  ...(error && { error }),
})

const journeys = (
  done: Journey[],
  more: Partial<PartResult["journeys"]> = {},
): PartResult => ({
  finished: true,
  journeys: {
    planned: done.map(({ id }) => id),
    done,
    problems: [],
    compared: true,
    ...more,
  },
})

const nightly = (parts: PartResult[], screens: PartResult = SCREENS) => {
  writePart(results, SCREENS_PART, screens)
  for (const [index, part] of parts.entries())
    writePart(results, journeysPart(index + 1), part)
  return summarize(results, { screens: true, journeys: [1, 2] })
}

const SCREENS = {
  finished: true,
  screens: { count: 2, broken: [], problems: [] },
}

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
      "skipped",
    ])
    expect(
      statuses(nightly([passed, journeys([], { appFailure: "No database" })])),
    ).toEqual(["failed", "passed", "skipped", "skipped"])
    expect(
      statuses(
        nightly([passed, passed], {
          finished: true,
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

  it.each([
    ["left nothing", undefined],
    ["was stopped", { ...journeys([]), finished: false }],
    ["left a file without a result", {}],
  ])("are not passed when a part %s", (_, part) => {
    writePart(results, journeysPart(1), journeys([journey("passed")]))
    if (part) writePart(results, journeysPart(2), part as PartResult)
    const summary = summarize(results, { screens: true, journeys: [1, 2] })
    expect(statuses(summary)).toEqual(["failed", "failed", "failed", "failed"])
    expect(summary.app.failures.join()).toMatch(/Part 2 did not finish/)
  })

  it("are not passed when a part was cut short as it wrote", () => {
    nightly([journeys([journey("passed")]), journeys([journey("passed")])])
    writeFileSync(join(results, "parts/journeys-2.json"), '{"finished": tr')
    const summary = summarize(results, { screens: true, journeys: [1, 2] })
    expect(summary.journeys.status).toBe("failed")
  })

  it("are not passed without the result of a planned journey", () => {
    const planned = ["one", "two"]
    const summary = nightly([
      journeys([journey("passed")]),
      journeys([{ ...journey("passed"), id: "one" }], { planned }),
    ])
    expect(statuses(summary)).toEqual(["passed", "passed", "failed", "skipped"])
    expect(summary.journeys.problems).toEqual([
      "Part 2 has no result for 1 of its journeys.",
    ])
  })

  it("say that a part had no journey to run", () => {
    const summary = nightly([journeys([journey("passed")]), journeys([])])
    expect(statuses(summary)).toEqual(Array(4).fill("passed"))
    expect(writeReport(summary)).toContain("Part 2 had none to run")
  })

  it.each([
    ["every journey is skipped", [journey("skipped")]],
    ["there is none", []],
  ])("are not passed when %s", (_, done) => {
    const summary = nightly([journeys(done), journeys([])])
    expect(statuses(summary).slice(2)).toEqual(["failed", "skipped"])
    expect(summary.journeys.problems.join()).toMatch(/^No journey ran/)
  })
})

describe("what a journey came to", () => {
  it.each([
    ["passed", "passed", ["passed"]],
    ["passed", "failed", ["failed"]],
    ["passed", "passed", ["passed", "passed"]],
    ["flaky", "passed", ["failed", "passed"]],
    ["flaky", "passed", ["timedOut", "passed"]],
    ["failed", "passed", ["failed", "skipped"]],
    ["failed", "skipped", ["failed", "skipped"]],
    ["failed", "passed", ["failed", "interrupted"]],
    ["failed", "passed", ["passed", "failed"]],
    ["skipped", "skipped", ["skipped"]],
    ["failed", "passed", ["skipped"]],
    ["failed", "passed", []],
  ] as const)("is %s when %s is expected of %j", (status, expected, tries) => {
    expect(
      statusOf({
        expectedStatus: expected,
        results: tries.map((each) => ({ status: each })),
      }),
    ).toBe(status)
  })
})

describe("the credentials of a project", () => {
  afterEach(() => vi.unstubAllEnvs())

  const take = (text: string, github = "true") => {
    vi.stubEnv("E2E_ENV", text)
    vi.stubEnv("GITHUB_ACTIONS", github)
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true)
    const names = takeCredentials()
    const written = write.mock.calls.map(([line]) => line).join("")
    write.mockRestore()
    for (const name of names)
      onTestFinished(() => void delete process.env[name])
    return { names, written }
  }

  it("are variables, hidden from the log and the report", () => {
    const { names, written } = take(
      'POOL_KEY="$(touch /tmp/x) 50%"\n# a comment\nPOOL_PEM="first\nlast"\n',
    )
    expect(names).toEqual(["POOL_KEY", "POOL_PEM"])
    expect(process.env.POOL_KEY).toBe("$(touch /tmp/x) 50%")
    expect(process.env.E2E_ENV).toBeUndefined()
    expect(written.split("\n").toSorted()).toEqual([
      "",
      "::add-mask::$(touch /tmp/x) 50%25",
      "::add-mask::first",
      "::add-mask::last",
    ])
    expect(hideCredentials("Got first\nlast")).toBe("Got ***\n***")
  })

  it("are hidden however a part has them, and leave its results alone", () => {
    const secret = 'pa55 "wo/rd" ü'
    take(`POOL_KEY='${secret}'\nPOOL_NAME=passed\n`)
    const error = [
      secret,
      JSON.stringify(secret),
      JSON.stringify({ body: JSON.stringify(secret) }),
      String.raw`pa55 \"wo\/rd\" \u00FC`,
      encodeURIComponent(secret),
      new URL(`http://notes.test/?key=${secret}`).href,
      new URLSearchParams({ key: secret }).toString(),
      encodeURIComponent(encodeURIComponent(secret)),
    ].join("\n")
    writePart(results, journeysPart(1), journeys([journey("passed", error)]))
    const { journeys: read } = summarize(results, {
      screens: false,
      journeys: [1],
    })
    expect(read.status).toBe("passed")
    expect(read.done[0]?.error).toBe(
      [
        "***",
        '"***"',
        String.raw`{"body":"\"***\""}`,
        "***",
        "***",
        "http://notes.test/?key=***",
        "key=***",
        "***",
      ].join("\n"),
    )
  })

  it("are nothing when they are absent or empty", () => {
    expect(take("")).toEqual({ names: [], written: "" })
    expect(take("\n  \n")).toEqual({ names: [], written: "" })
  })

  it("stay out of a log that hides nothing", () => {
    expect(take("POOL_KEY=secret", "").written).toBe("")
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
