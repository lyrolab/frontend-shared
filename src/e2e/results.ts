import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { readJson } from "../dev-login/http.js"
import { CHANGES } from "./context.js"
import { hideCredentials } from "./credentials.js"

/** One journey, planned or run. */
export interface Journey {
  /** What Playwright knows it by. */
  id: string
  feature: string
  title: string
  /** `<file>:<line>`, from `e2e`. */
  place: string
  /** Whether it moves the date of the app: its tag is `@clock`. */
  movesClock: boolean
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
  /** Whether it ran to its end, whatever it found. */
  finished: boolean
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
    /** The `id` of each one it had to run, as soon as it knows them. */
    planned: string[]
    done: Journey[]
    problems: string[]
    compared: boolean
  }
}

const PARTS = "parts"

/** A part is published: no text in it shows a credential. `status` is a word of ours. */
export const writePart = (results: string, name: string, part: PartResult) => {
  mkdirSync(join(results, PARTS), { recursive: true })
  writeFileSync(
    join(results, PARTS, `${name}.json`),
    JSON.stringify(
      part,
      (key, value: unknown) =>
        typeof value === "string" && key !== "status"
          ? hideCredentials(value)
          : value,
      2,
    ),
  )
}

/** Nothing for a part that is missing, or whose file was cut short. */
const readPart = (results: string, name: string) => {
  const file = join(results, PARTS, `${name}.json`)
  return existsSync(file)
    ? (readJson(readFileSync(file, "utf8")) as Partial<PartResult> | undefined)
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
  journeys: {
    status: Status
    note?: string
    done: Journey[]
    problems: string[]
  }
  pictures: { status: Status; changes: PictureChange[] }
}

/** Puts the parts of a run together. Only what the parts prove passes. */
export const summarize = (
  results: string,
  expected: { screens: boolean; journeys: number[] },
): Summary => {
  const lost = (what: string) =>
    `${what} did not finish: the machine, the installation or the time limit stopped it.`

  const screensPart = readPart(results, SCREENS_PART)
  const screens = screensPart?.finished ? screensPart.screens : undefined
  const screensProblems =
    screens?.problems ?? (expected.screens ? [lost("The screens")] : [])
  const broken = screens?.broken ?? []

  const parts = expected.journeys.map((part) => {
    const label = expected.journeys.length > 1 ? `Part ${part}` : "The app"
    const { finished, journeys } = readPart(results, journeysPart(part)) ?? {}
    return { label, found: finished ? journeys : undefined }
  })
  const lostParts = parts.filter(({ found }) => !found)
  const appFailures = parts.flatMap(({ label, found }) => {
    if (!found) return [lost(label)]
    return found.appFailure ? [`${label}: ${found.appFailure}`] : []
  })
  const done = parts.flatMap(({ found }) => found?.done ?? [])
  const problems = parts.flatMap(({ label, found }) => {
    if (!found) return [`${label} did not say what its journeys came to.`]
    const ids = new Set(found.done.map(({ id }) => id))
    const missing = found.planned.filter((id) => !ids.has(id)).length
    return [
      ...found.problems,
      ...(missing > 0 && !found.appFailure
        ? [`${label} has no result for ${missing} of its journeys.`]
        : []),
    ]
  })
  const isTold = appFailures.length > 0 || problems.length > 0
  if (
    parts.length > 0 &&
    !isTold &&
    done.every(({ status }) => status === "skipped")
  )
    problems.push(
      done.length > 0
        ? "No journey ran: every one is skipped."
        : "No journey ran.",
    )
  const empty = parts.filter(({ found }) => found?.planned.length === 0)

  const changes = listChanges(results)
  const journeysFailed =
    problems.length > 0 || done.some(({ status }) => status === "failed")
  const ranAll = parts.length > 0 && appFailures.length === 0
  return {
    app: {
      status:
        appFailures.length > 0
          ? "failed"
          : done.length > 0
            ? "passed"
            : "skipped",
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
      status: journeysFailed ? "failed" : ranAll ? "passed" : "skipped",
      ...(empty.length > 0 && {
        note: `${empty.map(({ label }) => label).join(", ")} had none to run`,
      }),
      done,
      problems,
    },
    pictures: {
      // A journey that failed may not have reached its pictures.
      status:
        changes.length > 0
          ? "changed"
          : lostParts.length > 0
            ? "failed"
            : ranAll &&
                !journeysFailed &&
                parts.every(({ found }) => found?.compared)
              ? "passed"
              : "skipped",
      changes,
    },
  }
}
