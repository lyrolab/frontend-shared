import { join } from "node:path"

/** What `lyro-e2e` tells the Playwright it starts. */
export interface RunContext {
  /** The folder of the whole run. */
  results: string
  /** The folder Playwright writes in. */
  output: string
  /** Whether pictures are compared with the references. */
  compare: boolean
  /** The service of `worker.config.mjs` the journeys open. */
  frontend: string
  /** The names of the variables `E2E_ENV` gave. */
  credentials: string[]
}

export const CONTEXT = "LYRO_E2E"

export const RESULTS = ".results"

/** The context of this process, or a plain one for a Playwright someone started by hand in `e2e`. */
export const readContext = (): RunContext => {
  const given = process.env[CONTEXT]
  if (given) return JSON.parse(given) as RunContext
  const results = join(process.cwd(), RESULTS)
  return {
    results,
    output: join(results, "playwright"),
    compare: false,
    frontend: "frontend",
    credentials: [],
  }
}

/** Where `picture` puts what differs from the references. */
export const CHANGES = "changes"
