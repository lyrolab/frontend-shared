import {
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { findUp } from "../dev-login/address.js"
import { findCommand, lastLines, runCommand } from "./command.js"
import { hideCredentials } from "./credentials.js"

/** What `worker status --json` and `.worker/runtime.json` say, as far as a run needs it. */
export interface WorkerStatus {
  status: string
  mode?: string
  /** The set of data it runs on. */
  id?: string
  /** The sets `worker up` resumes, by mode. */
  kept?: Record<string, string>
  error?: string
  services?: Record<string, { origin: string; url: string }>
}

/** Why the app is not there for the journeys. */
export class AppFailure extends Error {}

/** The command that puts the environment back as it was. */
export const wayBack = ({ status, mode, kept = {} }: WorkerStatus) => {
  if (status === "running") return mode === "fakes" ? ["up", "--fakes"] : ["up"]
  return Object.keys(kept).length > 0 ? ["down", "--keep"] : ["down"]
}

const setsOf = ({ id, kept = {} }: WorkerStatus) => [
  ...(id ? [id] : []),
  ...Object.values(kept),
]

const reasonIn = (output: string) => hideCredentials(lastLines(output))

const say = (text: string) => process.stdout.write(`${text}\n`)

/**
 * The repository's `worker` environment. `variables` are those of the run alone: what it puts back
 * does not start with them.
 */
export const createEnvironment = (e2e: string, variables: string[]) => {
  const command = findCommand(e2e, "worker")
  const config = findUp(e2e, "worker.config.mjs")
  const root = dirname(config ?? e2e)
  const state = join(root, ".worker")

  /** What was there before the run first started the app. */
  let before: WorkerStatus | undefined
  /** The sets of data that were there, or that the run made. Any other is someone else's. */
  const known = new Set<string>()
  /** The set the run started. */
  let own: string | undefined
  /** Whether a journey may have moved the date of that set. */
  let isDated = false

  const readStatus = async (signal?: AbortSignal) => {
    // It exits with 1 when nothing runs.
    const { stdout, output } = await runCommand([command, "status", "--json"], {
      cwd: e2e,
      signal,
      quiet: true,
    })
    try {
      return JSON.parse(stdout) as WorkerStatus
    } catch {
      throw new AppFailure(`\`worker status\` failed:\n${reasonIn(output)}`)
    }
  }

  /** What the environment is once it has finished starting or stopping. */
  const settle = async (signal?: AbortSignal) => {
    for (;;) {
      const status = await readStatus(signal)
      if (["running", "stopped", "absent"].includes(status.status))
        return status
      await sleep(500)
    }
  }

  /** Whether someone else has started or switched the environment since the run did. */
  const isTaken = (now: WorkerStatus) =>
    (now.status === "running" && (now.mode !== "fakes" || now.id !== own)) ||
    setsOf(now).some((id) => !known.has(id))

  const refuseTaken = (now: WorkerStatus) => {
    if (isTaken(now))
      throw new AppFailure(
        "Someone else started the environment while the journeys ran.",
      )
  }

  return {
    /** Starts the app with fakes, on empty data unless it runs with them already. */
    startWithFakes: async (fresh: boolean, signal: AbortSignal) => {
      if (!config) throw new AppFailure(`No worker.config.mjs above ${e2e}`)
      const now = await settle(signal)
      if (!now.kept)
        throw new AppFailure(
          "Journeys need `worker up --fakes`, which comes with @lyrolab/worker-env 2.1",
        )
      if (before) refuseTaken(now)
      else {
        before = now
        for (const id of setsOf(now)) known.add(id)
      }
      const isReady =
        now.status === "running" && now.mode === "fakes" && !isDated
      try {
        const { code, output } = await runCommand(
          [command, "up", "--fakes", ...(fresh || !isReady ? ["--fresh"] : [])],
          { cwd: e2e, signal },
        )
        if (code !== 0) throw new AppFailure(reasonIn(output))
        isDated = false
      } finally {
        const { mode, id, kept } = await settle()
        own = mode === "fakes" ? id : kept?.fakes
        if (own) known.add(own)
      }
    },
    /** Says that a journey is about to move the date. */
    expectAnotherDate: () => {
      isDated = true
    },
    /** Fails when the app of the run is no longer there. */
    expectRunning: async (signal: AbortSignal) => {
      const now = await settle(signal)
      refuseTaken(now)
      if (now.status === "running") return
      const file = join(state, "runtime.json")
      const { error } = existsSync(file)
        ? (JSON.parse(readFileSync(file, "utf8")) as WorkerStatus)
        : {}
      throw new AppFailure(
        `It stopped while the journeys ran${error ? `: ${hideCredentials(error)}` : ""}`,
      )
    },
    /** Undoes what the run started, and nothing else. Nothing interrupts it. */
    putBack: async () => {
      if (!before) return
      const way = wayBack(before)
      const env = Object.fromEntries(
        [
          ...Object.keys(process.env).filter((name) => name.startsWith("E2E_")),
          ...variables,
        ].map((name) => [name, undefined]),
      )
      const put = (args: string[]) =>
        runCommand([command, ...args], { cwd: e2e, env })
      const now = await settle()
      const isAsBefore =
        now.status === "running" &&
        now.id === before.id &&
        now.mode === before.mode
      if (isAsBefore && !isDated) return
      if (isTaken(now)) {
        say(
          "\nSomeone else started the environment during the run: it stays as it is now.",
        )
        return
      }
      say("\nPutting the environment back as it was")
      // The fakes stay, running or kept: they get the real date again.
      if (isDated && way.join() !== "down")
        await put(["up", "--fakes", "--fresh"])
      const { code } = await put(way)
      if (code !== 0)
        throw new Error(
          `The environment is not as it was before. This brings it back:\n  cd "${root}" && "${command}" ${way.join(" ")}`,
        )
      say("The environment is back as it was")
    },
    /** Copies the logs of the app, which the next start empties. */
    copyLogs: (to: string) => {
      mkdirSync(to, { recursive: true })
      for (const file of globSync(join(state, "*.log")))
        copyFileSync(file, join(to, basename(file)))
    },
  }
}

export type Environment = ReturnType<typeof createEnvironment>
