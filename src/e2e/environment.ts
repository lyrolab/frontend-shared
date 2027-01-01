import { copyFileSync, globSync, mkdirSync, readFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { findUp } from "../dev-login/address.js"
import { findCommand, runCommand } from "./command.js"

/** What `worker status --json` and `.worker/runtime.json` say, as far as a run needs it. */
export interface WorkerStatus {
  status: string
  mode?: string
  /** The data `worker up` resumes, by mode. */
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

const lastLines = (text: string) =>
  text.trim().split("\n").slice(-15).join("\n")

/** The repository's `worker` environment. */
export const createEnvironment = (e2e: string) => {
  const command = findCommand(e2e, "worker")
  const config = findUp(e2e, "worker.config.mjs")
  if (!config) throw new AppFailure(`No worker.config.mjs above ${e2e}`)
  const state = join(dirname(config), ".worker")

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

  /** What the environment is once it has finished starting or stopping. */
  const settle = async (signal?: AbortSignal) => {
    for (;;) {
      const status = await readStatus(signal)
      if (["running", "stopped", "absent"].includes(status.status))
        return status
      await sleep(500)
    }
  }

  const startWithFakes = async (fresh: boolean, signal: AbortSignal) => {
    const { code, output } = await runCommand(
      [command, "up", "--fakes", ...(fresh ? ["--fresh"] : [])],
      { cwd: e2e, signal },
    )
    if (code !== 0) throw new AppFailure(lastLines(output))
  }

  return {
    /** Says how the environment is, and refuses one that cannot run with fakes. */
    check: async (signal: AbortSignal) => {
      const status = await settle(signal)
      if (!status.kept)
        throw new AppFailure(
          "Journeys need `worker up --fakes`, which comes with @lyrolab/worker-env 2.1",
        )
      return status
    },
    startWithFakes,
    /** Fails when a service of the app has stopped since it started. */
    expectRunning: async (signal: AbortSignal) => {
      const { status } = await readStatus(signal)
      if (status === "running") return
      const { error } = JSON.parse(
        readFileSync(join(state, "runtime.json"), "utf8"),
      ) as WorkerStatus
      throw new AppFailure(
        `It stopped while the journeys ran${error ? `: ${error}` : ""}`,
      )
    },
    /** Puts back what `check` saw. Nothing interrupts it. */
    putBack: async (before: WorkerStatus) => {
      await settle()
      const args = wayBack(before)
      const { code } = await runCommand([command, ...args], { cwd: e2e })
      if (code !== 0)
        throw new Error(
          `The environment is not as it was before. Run \`worker ${args.join(" ")}\`.`,
        )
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
