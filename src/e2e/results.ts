import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { CHANGES } from "./context.js"

/** One journey, or one screen that cannot be used. */
export interface Journey {
  feature: string
  title: string
  /** `<file>:<line>`, from `e2e`. */
  place: string
  status: "passed" | "flaky" | "failed" | "skipped"
  error?: string
}

export interface BrokenScreen {
  feature: string
  id: string
  problems: string[]
  /** Its picture, from the folder of the run. */
  file?: string
}

/** What one part of a run found. A nightly has several, each on its own machine. */
export interface PartResult {
  screens?: {
    skipped?: string
    count: number
    broken: BrokenScreen[]
    /** What went wrong beside the screens themselves. */
    problems: string[]
  }
  journeys?: {
    /** Why the app was not there. */
    appFailure?: string
    done: Journey[]
    problems: string[]
    compared: boolean
  }
}

const PARTS = "parts"

export const writePart = (results: string, name: string, part: PartResult) => {
  mkdirSync(join(results, PARTS), { recursive: true })
  writeFileSync(
    join(results, PARTS, `${name}.json`),
    JSON.stringify(part, null, 2),
  )
}

const readPart = (results: string, name: string) => {
  const file = join(results, PARTS, `${name}.json`)
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as PartResult)
    : undefined
}

export const SCREENS_PART = "screens"
export const journeysPart = (part = 1) => `journeys-${part}`

export interface PictureChange {
  feature: string
  name: string
  /** Without a reference, it is a new one. */
  isNew: boolean
}

export const changeFiles = (folder: string, feature: string, name: string) => {
  const file = (kind: string) =>
    join(folder, CHANGES, feature, `${name}.${kind}.png`)
  return {
    reference: file("reference"),
    now: file("new"),
    difference: file("difference"),
  }
}

export const listChanges = (results: string): PictureChange[] =>
  globSync(join(results, CHANGES, "*/*.new.png"))
    .toSorted()
    .map((file) => {
      const feature = basename(dirname(file))
      const name = basename(file, ".new.png")
      const { reference } = changeFiles(results, feature, name)
      return { feature, name, isNew: !existsSync(reference) }
    })

export type Status = "passed" | "failed" | "changed" | "skipped"

export interface Summary {
  app: { status: Status; failures: string[] }
  screens: {
    status: Status
    note?: string
    count: number
    broken: BrokenScreen[]
    problems: string[]
  }
  journeys: { status: Status; done: Journey[]; problems: string[] }
  pictures: { status: Status; changes: PictureChange[] }
}

/** Puts the parts of a run together. A part that left nothing did not finish. */
export const summarize = (
  results: string,
  expected: { screens: boolean; journeys: number[] },
): Summary => {
  const lost = (what: string) =>
    `${what} did not finish: the machine, the installation or the time limit stopped it.`

  const { screens } = readPart(results, SCREENS_PART) ?? {}
  const screensProblems =
    screens?.problems ?? (expected.screens ? [lost("The screens")] : [])
  const broken = screens?.broken ?? []

  const parts = expected.journeys.map((part) => ({
    label: expected.journeys.length > 1 ? `Part ${part}` : "The app",
    found: readPart(results, journeysPart(part))?.journeys,
  }))
  const appFailures = parts.flatMap(({ label, found }) => {
    if (!found) return [lost(label)]
    return found.appFailure ? [`${label}: ${found.appFailure}`] : []
  })
  const done = parts.flatMap(({ found }) => found?.done ?? [])
  const problems = parts.flatMap(({ found }) => found?.problems ?? [])
  if (parts.length > 0 && appFailures.length === 0 && done.length === 0)
    problems.push("No journey ran.")

  const changes = listChanges(results)
  const journeysFailed =
    problems.length > 0 || done.some(({ status }) => status === "failed")
  return {
    app: {
      status:
        parts.length === 0
          ? "skipped"
          : appFailures.length > 0
            ? "failed"
            : "passed",
      failures: appFailures,
    },
    screens: {
      status:
        broken.length > 0 || screensProblems.length > 0
          ? "failed"
          : !screens || screens.skipped
            ? "skipped"
            : "passed",
      note: screens?.skipped,
      count: screens?.count ?? 0,
      broken,
      problems: screensProblems,
    },
    journeys: {
      status: journeysFailed
        ? "failed"
        : done.length > 0
          ? "passed"
          : "skipped",
      done,
      problems,
    },
    pictures: {
      status:
        changes.length > 0
          ? "changed"
          : parts.some(({ found }) => found?.compared && found.done.length > 0)
            ? "passed"
            : "skipped",
      changes,
    },
  }
}
