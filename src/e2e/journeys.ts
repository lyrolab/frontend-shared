import { join } from "node:path"
import { AppFailure, type Environment } from "./environment.js"
import type { Playwright } from "./playwright.js"
import type { Journey, PartResult } from "./results.js"

/** The tag of a journey that moves the app's clock. */
const MOVES_THE_CLOCK = ["--grep", "@clock"]
const LEAVES_THE_CLOCK = ["--grep-invert", "@clock"]

interface Options {
  environment: Environment
  playwright: Playwright
  /** What chooses the journeys: their files, and the part of them. */
  chosen: string[]
  shard: string[]
  /** Whether the run empties the data of the fakes as it starts. */
  fresh: boolean
  /** The folder of the whole run. */
  results: string
  part: string
  compared: boolean
  signal: AbortSignal
}

const replace = (journeys: Journey[], again: Journey[]) =>
  journeys.map((journey) => {
    const second = again.find(
      ({ place, title }) => place === journey.place && title === journey.title,
    )
    if (!second) return journey
    return second.status === "passed"
      ? { ...second, status: "flaky" as const, error: journey.error }
      : second
  })

/**
 * Runs the journeys with fakes. Those that move the clock come first and one by one, on empty data:
 * what they date from another year would be in the way of the others.
 */
export const runJourneys = async ({
  environment,
  playwright,
  chosen,
  shard,
  fresh,
  results,
  part,
  compared,
  signal,
}: Options): Promise<NonNullable<PartResult["journeys"]>> => {
  const done: Journey[] = []
  const problems: string[] = []
  const run = async (name: string, args: string[]) => {
    const found = await playwright.run(`${part}-${name}`, args)
    problems.push(...found.problems)
    const failed = found.journeys.filter(({ status }) => status === "failed")
    if (failed.length > 0 || found.problems.length > 0)
      environment.copyLogs(join(results, "logs", `${part}-${name}`))
    return { journeys: found.journeys, failed }
  }

  const runClock = async (args: string[]) => {
    await environment.startWithFakes(true, signal)
    const first = await run("clock", [...args, "--workers=1", "--retries=0"])
    if (first.failed.length === 0) return first.journeys
    // A journey that failed may have left anything behind.
    await environment.startWithFakes(true, signal)
    if (!process.env.CI) return first.journeys
    const places = first.failed.map(({ place }) => place)
    const second = await run("clock-again", [
      ...places,
      ...MOVES_THE_CLOCK,
      "--workers=1",
      "--retries=0",
    ])
    if (second.failed.length > 0) await environment.startWithFakes(true, signal)
    return replace(first.journeys, second.journeys)
  }

  const clock = [...chosen, ...MOVES_THE_CLOCK, ...shard]
  const others = [...chosen, ...LEAVES_THE_CLOCK, ...shard]
  const planned = [await playwright.list(clock), await playwright.list(others)]
  const unreadable = [...new Set(planned.flatMap((plan) => plan.problems))]
  if (unreadable.length > 0) return { done, problems: unreadable, compared }
  const [hasClock, hasOthers] = planned.map(
    ({ journeys }) => journeys.length > 0,
  )
  if (!hasClock && !hasOthers) return { done, problems, compared }
  try {
    if (hasClock) done.push(...(await runClock(clock)))
    else await environment.startWithFakes(fresh, signal)
    if (hasOthers) done.push(...(await run("journeys", others)).journeys)
    await environment.expectRunning(signal)
  } catch (error) {
    if (!(error instanceof AppFailure)) throw error
    environment.copyLogs(join(results, "logs", `${part}-app`))
    return { appFailure: error.message, done, problems, compared }
  }
  return { done, problems, compared }
}
