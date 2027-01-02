import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { messageOf } from "../dev-login/http.js"
import { acceptPictures } from "./accept.js"
import { Interrupted } from "./command.js"
import { RESULTS } from "./context.js"
import { takeCredentials } from "./credentials.js"
import { createEnvironment } from "./environment.js"
import { featuresWith, findFeatures } from "./features.js"
import { runJourneys } from "./journeys.js"
import { takeTurn } from "./lock.js"
import { createPlaywright } from "./playwright.js"
import { writePicturePage, writeReport } from "./report.js"
import {
  journeysPart,
  SCREENS_PART,
  summarize,
  writePart,
  type PartResult,
} from "./results.js"
import { runScreens } from "./screens.js"
import { readSettings } from "./settings.js"

const HELP = `pnpm e2e [feature…] [options]

Runs the screens of these features of e2e/features, then their journeys on the whole app with
fake paid services, and puts the environment back as it was. Without a feature, runs them all.
Everything a run leaves is in e2e/${RESULTS}.

  --screens     only the screens
  --journeys    only the journeys
  --fresh       empties the data of the fakes, also when the environment already runs with them
  --nightly     runs Playwright in its Linux image, and compares the pictures with the references
  --part 2/3    only the second third of the journeys
  --mask        only hides the values of E2E_ENV from GitHub's log

pnpm e2e accept <run> [feature…]
  Makes the new pictures of a nightly the references: the number of its run, or its address.

pnpm e2e report <folder> --parts <n>
  Puts the parts of a nightly together: writes report.md, pictures.html and results.txt there.
`

/** What the command ends with. */
const PASSED = 0
/** It ran to its end, and something failed. */
const FAILED = 1
/** It did not run to its end, or did not put the environment back. */
const INCOMPLETE = 2

const say = (text: string) => process.stdout.write(`${text}\n`)

const readPart = (asked = "1/1") => {
  const [, part, parts] = /^(\d+)\/(\d+)$/.exec(asked)?.map(Number) ?? []
  if (!part || !parts || part > parts)
    throw new Error(`--part takes 2/3 for the second of three, not ${asked}`)
  return { part, shard: parts > 1 ? [`--shard=${part}/${parts}`] : [] }
}

interface Options {
  screens?: boolean
  journeys?: boolean
  fresh?: boolean
  nightly?: boolean
  part?: string
}

const runFeatures = async (
  features: string,
  asked: string[],
  options: Options,
  signal: AbortSignal,
) => {
  // First, as the project's own code may write them in the log.
  const variables = takeCredentials()
  const e2e = dirname(features)
  const withScreens = featuresWith(features, "screens.ts")
  const withJourneys = featuresWith(features, "journeys.spec.ts")
  const known = [...new Set([...withScreens, ...withJourneys])].toSorted()
  for (const name of asked)
    if (!known.includes(name))
      throw new Error(
        `No feature is named ${name}. There are ${known.join(", ") || "none"}.`,
      )
  const both = !options.screens === !options.journeys
  const { part, shard } = readPart(options.part)
  const settings = await readSettings(e2e)
  const giveTurn = takeTurn(e2e)
  const results = join(e2e, RESULTS)
  try {
    rmSync(results, { recursive: true, force: true })
    mkdirSync(results, { recursive: true })
    writeFileSync(join(results, ".gitignore"), "*\n")

    if (both || options.screens) {
      const none = { count: 0, broken: [], problems: [] }
      writePart(results, SCREENS_PART, { finished: false, screens: none })
      const screens =
        settings.screens === false
          ? { ...none, skipped: "turned off in e2e/settings.ts" }
          : await runScreens(
              e2e,
              settings.frontend,
              asked,
              withScreens,
              results,
              !!options.nightly,
              signal,
            )
      writePart(results, SCREENS_PART, { finished: true, screens })
    }

    const chosen = asked.filter((name) => withJourneys.includes(name))
    // A project without any journey fails, whatever it is asked.
    const isOut =
      asked.length > 0 && chosen.length === 0 && withJourneys.length > 0
    if ((!both && !options.journeys) || isOut)
      return { results, journeys: [], isBack: true }

    const environment = createEnvironment(e2e, variables)
    const compared = !!options.nightly
    const name = journeysPart(part)
    const write = (
      finished: boolean,
      journeys: NonNullable<PartResult["journeys"]>,
    ) => writePart(results, name, { finished, journeys })
    let isBack = true
    try {
      const found = await runJourneys({
        environment,
        playwright: createPlaywright(
          e2e,
          {
            results,
            compare: compared,
            frontend: settings.frontend,
            credentials: variables,
          },
          signal,
        ),
        features: chosen,
        shard,
        fresh: !!options.fresh,
        results,
        part: name,
        compared,
        onPlan: (planned) =>
          write(false, { planned, done: [], problems: [], compared }),
        signal,
      })
      write(true, found)
    } finally {
      await environment.putBack().catch((error: unknown) => {
        isBack = false
        process.stderr.write(`\n${messageOf(error)}\n`)
      })
    }
    return { results, journeys: [part], isBack }
  } finally {
    giveTurn()
  }
}

const readOptions = () =>
  parseArgs({
    allowPositionals: true,
    options: {
      screens: { type: "boolean" },
      journeys: { type: "boolean" },
      fresh: { type: "boolean" },
      nightly: { type: "boolean" },
      part: { type: "string" },
      parts: { type: "string" },
      mask: { type: "boolean" },
      help: { type: "boolean" },
    },
  })

const reportNightly = (folder: string, parts: number) => {
  const summary = summarize(folder, {
    screens: true,
    journeys: Array.from({ length: parts }, (_, index) => index + 1),
  })
  const report = writeReport(summary, process.env.GITHUB_RUN_ID)
  writeFileSync(join(folder, "report.md"), `${report}\n`)
  writeFileSync(
    join(folder, "pictures.html"),
    writePicturePage(summary, folder),
  )
  const statuses = Object.entries(summary).map(
    ([name, { status }]) => `${name}=${status}\n`,
  )
  writeFileSync(join(folder, "results.txt"), statuses.join(""))
  say(report)
}

/** Does what the command line asks. Gives the code to end with. */
const main = async (signal: AbortSignal): Promise<number> => {
  const { values, positionals } = readOptions()
  const [first, ...rest] = positionals
  const cwd = process.cwd()
  if (values.help) {
    say(HELP)
    return PASSED
  }
  if (values.mask) {
    takeCredentials()
    return PASSED
  }
  if (first === "report") {
    const parts = Number(values.parts ?? 1)
    reportNightly(resolve(cwd, rest[0] ?? RESULTS), parts)
    return PASSED
  }
  const features = findFeatures(cwd)
  if (!features) throw new Error(`No e2e/features in or above ${cwd}`)
  if (first === "accept") {
    const [run, ...names] = rest
    if (!run) throw new Error("Which run? Give its number or its address.")
    const accepted = await acceptPictures(dirname(features), run, names, signal)
    say(
      accepted.length > 0
        ? `Look at them, then commit:\n${accepted.join("\n")}`
        : "The run has no new picture of these features",
    )
    return accepted.length > 0 ? PASSED : FAILED
  }
  const { results, journeys, isBack } = await runFeatures(
    features,
    positionals,
    values,
    signal,
  )
  const summary = summarize(results, { screens: false, journeys })
  say(`\n${writeReport(summary)}\n`)
  for (const pictures of ["screens/index.html", "pictures"]) {
    const place = join(results, pictures)
    if (existsSync(place)) say(`Pictures: ${place}`)
  }
  if (!isBack) return INCOMPLETE
  return [summary.app, summary.screens, summary.journeys].some(
    ({ status }) => status === "failed",
  )
    ? FAILED
    : PASSED
}

const stop = new AbortController()
process.stdin.once("end", () => stop.abort()).resume()
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => stop.abort())
// Whoever read the output may be gone, and the environment still has to be put back.
for (const stream of [process.stdout, process.stderr])
  stream.on("error", () => {})

process.exit(
  await main(stop.signal).catch((error: unknown) => {
    if (error instanceof Interrupted) say("Interrupted")
    else process.stderr.write(`${messageOf(error)}\n`)
    return INCOMPLETE
  }),
)
