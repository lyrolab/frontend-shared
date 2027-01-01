import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"

/** How long a command may take to stop before it is asked less kindly. */
const PATIENCE = 10_000

export interface CommandOptions {
  cwd: string
  /** Added to those of this process; `undefined` takes one away. */
  env?: Record<string, string | undefined>
  /** Stops the command, and everything it started, when it is aborted. */
  signal?: AbortSignal
  /** Keeps the output to itself. */
  quiet?: boolean
}

export class Interrupted extends Error {}

/** Runs a command to its end. Shows what it writes, unless it is quiet, and returns it. */
export const runCommand = async (
  [file, ...args]: [string, ...string[]],
  { cwd, env, signal, quiet }: CommandOptions,
): Promise<{ code: number | null; output: string; stdout: string }> => {
  if (signal?.aborted) throw new Interrupted()
  const child = spawn(file, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    // A group of its own, so that it stops with what it started.
    detached: true,
  })
  let output = ""
  let stdout = ""
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString()
    stdout += chunk.toString()
    if (!quiet) process.stdout.write(chunk)
  })
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString()
    if (!quiet) process.stderr.write(chunk)
  })

  const timers: NodeJS.Timeout[] = []
  const stop = () => {
    // Playwright and `docker run` stop cleanly on the first, and at once on the second.
    for (const [index, name] of (
      ["SIGINT", "SIGTERM", "SIGKILL"] as const
    ).entries())
      timers.push(
        setTimeout(() => {
          try {
            if (child.pid) process.kill(-child.pid, name)
          } catch {
            // It is gone already.
          }
        }, index * PATIENCE),
      )
  }
  signal?.addEventListener("abort", stop)
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", resolve)
      // What it leaves behind can hold its output open.
      child.once("exit", (exitCode) =>
        timers.push(setTimeout(() => resolve(exitCode), 1000)),
      )
    })
    if (signal?.aborted) throw new Interrupted()
    return { code, output, stdout }
  } finally {
    signal?.removeEventListener("abort", stop)
    for (const timer of timers) clearTimeout(timer)
  }
}

/** The end of what a command wrote, where it says why it failed. */
export const lastLines = (text: string) =>
  text.trim().split("\n").slice(-15).join("\n")

/** A command the package in `folder` can run, as its own scripts would find it. */
export const findCommand = (folder: string, name: string): string => {
  for (let at = folder; ; at = dirname(at)) {
    const file = join(at, "node_modules/.bin", name)
    if (existsSync(file)) return file
    if (dirname(at) === at)
      throw new Error(`\`${name}\` is not installed in ${folder}`)
  }
}

/** For a regular expression that finds this text. */
export const escapeExpression = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
