import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// The lint rules ship as they are: this is their path from src/ and from dist/.
import { COUNTING, EXCEPTIONS_FILE } from "../../src/oxlint/exceptions.js"

import { findCommand, runCommand } from "../e2e/command.js"

/** How many reports of each rule each file keeps. */
type Exceptions = Record<string, Record<string, number>>

const git = (folder: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })

const sorted = <T>(record: Record<string, T>) =>
  Object.fromEntries(
    Object.entries(record).toSorted(([a], [b]) => (a < b ? -1 : 1)),
  )

/** What each file that moved since a commit was called then. */
const renamesSince = (folder: string, commit: string) =>
  new Map(
    git(folder, "diff", "--relative", "-M", "--name-status", commit)
      .split("\n")
      .filter((line) => line.startsWith("R"))
      .map((line) => {
        const [, from, to] = line.split("\t")
        return [to!, from!] as const
      }),
  )

/**
 * Refuses a count above the one a file had, under the name it had then. Each is used once. A file
 * that could write whole handlers may write answers instead: what `lyro-orval rewrite` leaves of them.
 */
const refuseGrowth = (
  folder: string,
  commit: string,
  before: Exceptions,
  after: Exceptions,
) => {
  const renames = renamesSince(folder, commit)
  const grown = Object.entries(after).flatMap(([rule, counts]) => {
    const left = { ...before[rule] }
    if (rule === "answers-from-fixtures")
      for (const file of Object.keys(before["no-handwritten-handlers"] ?? {}))
        left[file] = Infinity
    return Object.entries(counts).flatMap(([file, count]) => {
      const name = file in left ? file : (renames.get(file) ?? file)
      const allowed = left[name] ?? 0
      left[name] = 0
      return count > allowed
        ? [`- ${file} has ${count} of lyrolab/${rule}, and may have ${allowed}`]
        : []
    })
  })
  if (grown.length > 0)
    throw new Error(`The list of exceptions only shrinks:\n${grown.join("\n")}`)
}

const countReports = async (folder: string): Promise<Exceptions> => {
  const { code, stdout } = await runCommand(
    [findCommand(folder, "oxlint"), "--format", "json"],
    { cwd: folder, env: { [COUNTING]: "true" }, quiet: true },
  )
  if (!stdout.startsWith("{"))
    throw new Error(`oxlint stopped with code ${code}:\n${stdout}`)
  const { diagnostics } = JSON.parse(stdout) as {
    diagnostics: { code?: string; filename: string }[]
  }
  const counts: Exceptions = {}
  for (const { code: name, filename } of diagnostics) {
    const rule = /^lyrolab\((?!restricted-syntax)(.+)\)$/.exec(name ?? "")?.[1]
    if (!rule) continue
    const files = (counts[rule] ??= {})
    files[filename] = (files[filename] ?? 0) + 1
  }
  return sorted(
    Object.fromEntries(
      Object.entries(counts).map(([rule, files]) => [rule, sorted(files)]),
    ),
  )
}

/** The script of `package.json` that says a project has started: from then on, no list means none. */
const CHECK = "lyro-orval exceptions --since"

const readIf = (read: () => string) => {
  try {
    return read()
  } catch {
    return undefined
  }
}

/** The list as a commit has it, or nothing when the project had not started. */
const listAt = (folder: string, commit: string): Exceptions | undefined => {
  const show = (file: string) =>
    readIf(() => git(folder, "show", `${commit}:./${file}`))
  const list = show(EXCEPTIONS_FILE)
  if (list !== undefined) return JSON.parse(list) as Exceptions
  return show("package.json")?.includes(CHECK) ? {} : undefined
}

const listNow = (folder: string): Exceptions | undefined => {
  const text = readIf(() => readFileSync(join(folder, EXCEPTIONS_FILE), "utf8"))
  return text === undefined ? undefined : (JSON.parse(text) as Exceptions)
}

/** Writes the first list of exceptions, then only ever lowers it. */
export const updateExceptions = async (folder: string): Promise<string> => {
  if (!existsSync(join(folder, "package.json")))
    throw new Error("Run this beside the package.json of the front end.")
  const before = listNow(folder) ?? listAt(folder, "HEAD")
  const counts = await countReports(folder)
  if (before) refuseGrowth(folder, "HEAD", before, counts)
  const total = Object.values(counts)
    .flatMap((files) => Object.values(files))
    .reduce((sum, count) => sum + count, 0)
  const file = join(folder, EXCEPTIONS_FILE)
  if (total === 0) rmSync(file, { force: true })
  else writeFileSync(file, `${JSON.stringify(counts, null, 2)}\n`)
  return total === 0
    ? "No exception is left"
    : `${EXCEPTIONS_FILE} holds ${total} exceptions`
}

/** Checks that no exception was added since a commit, by hand or otherwise. */
export const checkExceptions = (folder: string, commit: string): string => {
  if (!readFileSync(join(folder, "package.json"), "utf8").includes(CHECK))
    throw new Error(`Call this from a script of package.json: "${CHECK} …"`)
  const now = listNow(folder) ?? {}
  const base = git(folder, "merge-base", commit, "HEAD").trim()
  const before = listAt(folder, base)
  if (!before) return `The list starts here: ${commit} has none`
  refuseGrowth(folder, base, before, now)
  return `No exception was added since ${commit}`
}
