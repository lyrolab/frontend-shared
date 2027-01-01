import { join } from "node:path"
import { AppFailure, type Environment } from "./environment.js"
import type { Playwright } from "./playwright.js"
import type { Journey, PartResult } from "./results.js"

interface Options {
  environment: Environment
  playwright: Playwright
  /** The features whose journeys run, all of them when there is none. */
  features: string[]
  shard: string[]
  /** Whether the run empties the data of the fakes as it starts. */
  fresh: boolean
  /** The folder of the whole run. */
  results: string
  part: string
  compared: boolean
  /** Told what the run has to do, before it does any of it. */
  onPlan: (planned: string[]) => void
  signal: AbortSignal
}

/**
 * Runs the journeys with fakes. Those that move the date come first and one by one, each on an
 * environment of its own: a date, or what is written at it, would be in the way of the others.
 */
export const runJourneys = async ({
  environment,
  playwright,
  features,
  shard,
  fresh,
  results,
  part,
  compared,
  onPlan,
  signal,
}: Options): Promise<NonNullable<PartResult["journeys"]>> => {
  const plan = await playwright.list(features, shard)
  const planned = plan.journeys.map(({ id }) => id)
  const done: Journey[] = []
  const problems = [...new Set(plan.problems)]
  if (problems.length > 0) return { planned, done, problems, compared }
  onPlan(planned)

  const run = async (name: string, asked: Journey[], ...args: string[]) => {
    const found = await playwright.run(`${part}-${name}`, asked, args)
    problems.push(...found.problems)
    if (
      found.problems.length > 0 ||
      found.journeys.some(({ status }) => status === "failed")
    )
      environment.copyLogs(join(results, "logs", `${part}-${name}`))
    return found.journeys
  }

  const runClock = async (name: string, journey: Journey) => {
    await environment.startWithFakes(true, signal)
    environment.expectAnotherDate()
    return run(name, [journey], "--workers=1", "--retries=0")
  }

  try {
    const clock = plan.journeys.filter(({ movesClock }) => movesClock)
    for (const [index, journey] of clock.entries()) {
      const name = `clock-${index + 1}`
      const first = await runClock(name, journey)
      const at = done.push(...first) - first.length
      await environment.expectRunning(signal)
      const failure = first.find(({ status }) => status === "failed")
      if (!failure || !process.env.CI) continue
      const second = await runClock(`${name}-again`, journey)
      if (second.every(({ status }) => status === "passed"))
        done.splice(at, first.length, { ...failure, status: "flaky" })
    }
    const others = plan.journeys.filter(({ movesClock }) => !movesClock)
    if (others.length > 0) {
      await environment.startWithFakes(fresh, signal)
      done.push(...(await run("journeys", others)))
    }
    if (planned.length > 0) await environment.expectRunning(signal)
  } catch (error) {
    if (!(error instanceof AppFailure)) throw error
    environment.copyLogs(join(results, "logs", `${part}-app`))
    return { appFailure: error.message, planned, done, problems, compared }
  }
  return { planned, done, problems, compared }
}
