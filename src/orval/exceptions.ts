import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { findCommand, runCommand } from "../e2e/command.js"

/** The same names as in the lint rules, which ship as they are: src/oxlint/exceptions.js. */
const FILE = "lint-exceptions.json"
const COUNTING = "LYRO_ORVAL_COUNTING"

const RULES = [
  "no-handwritten-handlers",
  "answers-from-fixtures",
  "no-mocked-client",
  "no-old-client",
]

/** How many reports of each rule each file keeps. */
type Exceptions = Record<string, Record<string, number>>

const git = (folder: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })

const sortedEntries = (counts: Record<string, number>) =>
  Object.entries(counts).toSorted(([a], [b]) => (a < b ? -1 : 1))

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

const growth = (
  before: Exceptions,
  after: Exceptions,
  renames: Map<string, string>,
) =>
  Object.entries(after).flatMap(([rule, counts]) =>
    Object.entries(counts).flatMap(([file, count]) => {
      const allowed =
        before[rule]?.[file] ?? before[rule]?.[renames.get(file) ?? ""] ?? 0
      return count > allowed
        ? [`${file} has ${count} of lyrolab/${rule}, and may have ${allowed}`]
        : []
    }),
  )

const refuseGrowth = (grown: string[]) => {
  if (grown.length > 0)
    throw new Error(
      `The list of exceptions only shrinks:\n${grown.map((line) => `- ${line}`).join("\n")}`,
    )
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
    const rule = RULES.find((known) => name === `lyrolab(${known})`)
    if (!rule) continue
    const files = (counts[rule] ??= {})
    files[filename] = (files[filename] ?? 0) + 1
  }
  return Object.fromEntries(
    RULES.filter((rule) => counts[rule]).map((rule) => [
      rule,
      Object.fromEntries(sortedEntries(counts[rule]!)),
    ]),
  )
}

const readList = (text: string) => JSON.parse(text) as Exceptions

/** Writes the first list of exceptions, then only ever lowers it. */
export const updateExceptions = async (folder: string): Promise<string> => {
  const file = join(folder, FILE)
  const counts = await countReports(folder)
  if (existsSync(file))
    refuseGrowth(
      growth(
        readList(readFileSync(file, "utf8")),
        counts,
        renamesSince(folder, "HEAD"),
      ),
    )
  writeFileSync(file, `${JSON.stringify(counts, null, 2)}\n`)
  const total = Object.values(counts)
    .flatMap((files) => Object.values(files))
    .reduce((sum, count) => sum + count, 0)
  return `${FILE} holds ${total} exceptions`
}

/** Checks that no exception was added since a commit, by hand or otherwise. */
export const checkExceptions = (folder: string, commit: string): string => {
  const base = git(folder, "merge-base", commit, "HEAD").trim()
  let before: string
  try {
    before = git(folder, "show", `${base}:./${FILE}`)
  } catch {
    return `${FILE} is new since ${commit}`
  }
  refuseGrowth(
    growth(
      readList(before),
      readList(readFileSync(join(folder, FILE), "utf8")),
      renamesSince(folder, base),
    ),
  )
  return `No exception was added since ${commit}`
}
