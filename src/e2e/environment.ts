import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { findUp } from "../dev-login/address.js"
import { findCommand, lastLines, runCommand } from "./command.js"
import { credentialIn, hideCredentials } from "./credentials.js"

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

const TOO_OLD =
  "Journeys need `worker down --fakes`, which comes with @lyrolab/worker-env 2.2"

/** How long a stop may take before the run goes on: `worker down` then says what it waits for. */
const STOP_LIMIT = 30_000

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
  /** The fakes of the run. */
  let own: string | undefined
  /** Whether a journey may have moved the date of those fakes. */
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
      throw new AppFailure(`\`worker status\` failed:\n${lastLines(output)}`)
    }
  }

  /** What the environment is once it has finished starting or stopping, save for a stop that hangs. */
  const settle = async (signal?: AbortSignal) => {
    const limit = Date.now() + STOP_LIMIT
    for (;;) {
      const status = await readStatus(signal)
      if (["running", "stopped", "absent"].includes(status.status))
        return status
      if (status.status === "stopping" && Date.now() > limit) return status
      await sleep(500)
    }
  }

  const runsFakes = ({ status, mode }: WorkerStatus) =>
    status === "running" && mode === "fakes"

  const expectOwn = (now: WorkerStatus) => {
    if (now.status === "running" && (now.mode !== "fakes" || now.id !== own))
      throw new AppFailure(
        "Someone else started the environment while the journeys ran.",
      )
  }

  return {
    /** Starts the app with fakes, on empty data unless it runs with them already. */
    startWithFakes: async (fresh: boolean, signal: AbortSignal) => {
      if (!config) throw new AppFailure(`No worker.config.mjs above ${e2e}`)
      const now = await settle(signal)
      // An older `worker down` removes everything, whatever it is asked.
      if (!now.kept) throw new AppFailure(TOO_OLD)
      if (before) expectOwn(now)
      const worker = async (...args: string[]) => {
        const { code, output } = await runCommand([command, ...args], {
          cwd: e2e,
          signal,
        })
        if (code !== 0)
          throw new AppFailure(
            output.includes("Unknown option") ? TOO_OLD : lastLines(output),
          )
      }
      if (fresh || isDated || !runsFakes(now)) await worker("down", "--fakes")
      before ??= now
      try {
        await worker("up", "--fakes")
        isDated = false
      } finally {
        const { mode, id, kept } = await settle()
        own = mode === "fakes" ? id : kept?.fakes
      }
    },
    /** Says that a journey is about to move the date. */
    expectAnotherDate: () => {
      isDated = true
    },
    /** Fails when the app of the run is no longer there. */
    expectRunning: async (signal: AbortSignal) => {
      const now = await settle(signal)
      expectOwn(now)
      if (now.status === "running") return
      const file = join(state, "runtime.json")
      const { error } = existsSync(file)
        ? (JSON.parse(readFileSync(file, "utf8")) as WorkerStatus)
        : {}
      throw new AppFailure(
        `It stopped while the journeys ran${error ? `: ${error}` : ""}`,
      )
    },
    /**
     * Removes the fakes, and starts the development that ran. Neither can harm a development that
     * someone else starts at any moment; `worker up --fakes` would stop it. Nothing interrupts it.
     */
    putBack: async () => {
      if (!before) return
      const now = await settle()
      if (runsFakes(now) && (now.id !== own || (runsFakes(before) && !isDated)))
        return
      say("\nPutting the environment back as it was")
      const env = Object.fromEntries(
        [
          ...Object.keys(process.env).filter((name) => name.startsWith("E2E_")),
          ...variables,
        ].map((name) => [name, undefined]),
      )
      const ways = [
        ["down", "--fakes"],
        ...(before.status === "running" && before.mode !== "fakes"
          ? [["up"]]
          : []),
      ]
      const failed: string[] = []
      for (const way of ways) {
        const { code } = await runCommand([command, ...way], { cwd: e2e, env })
        if (code !== 0) failed.push(`"${command}" ${way.join(" ")}`)
      }
      if (failed.length > 0)
        throw new Error(
          `The environment is not as it was before. This brings it back:\n  cd "${root}" && ${failed.join(" && ")}`,
        )
      say(
        runsFakes(before)
          ? "The fakes that ran are gone: `worker up --fakes` starts new ones"
          : "The environment is back as it was",
      )
    },
    /** Copies the logs of the app, which the next start empties. They are published. */
    copyLogs: (to: string) => {
      mkdirSync(to, { recursive: true })
      for (const [index, file] of globSync(join(state, "*.log")).entries()) {
        const name = basename(file)
        writeFileSync(
          join(to, credentialIn(name, variables) ? `${index}.log` : name),
          hideCredentials(readFileSync(file, "utf8")),
        )
      }
    },
  }
}

export type Environment = ReturnType<typeof createEnvironment>
