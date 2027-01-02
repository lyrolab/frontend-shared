import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"

// The lint rules ship as they are: this is their path from src/ and from dist/.
import { COUNTING } from "../../src/oxlint/exceptions.js"

import { findCommand, runCommand } from "../e2e/command.js"

interface Diagnostic {
  code?: string
  message: string
  filename: string
  labels: { span: { offset: number } }[]
}

const UNUSED_DIRECTIVE = /^Unused \S+-disable/

/**
 * All that the rules of a project's Oxlint report in a folder, without the list of exceptions. It
 * throws when Oxlint could not read or check every file.
 */
export const runOxlint = async (
  project: string,
  cwd = project,
  /** What to call the files of the folder. */
  names = new Map<string, string>(),
): Promise<Diagnostic[]> => {
  const { code, output, stdout } = await runCommand(
    [findCommand(project, "oxlint"), "--format", "json"],
    { cwd, env: { [COUNTING]: "true" }, quiet: true },
  )
  const stopped = (why: string) =>
    new Error(`oxlint stopped with code ${code}:\n${why}`)
  if (!stdout.startsWith("{")) throw stopped(output)
  const { diagnostics } = JSON.parse(stdout) as { diagnostics: Diagnostic[] }
  const found = diagnostics.map((one) => ({
    ...one,
    filename: names.get(one.filename) ?? one.filename,
  }))
  // What a rule reports has its code. A file that does not parse, or a rule that throws, has none.
  const failures = found.filter(
    (one) => !one.code && !UNUSED_DIRECTIVE.test(one.message),
  )
  if (failures.length > 0)
    throw stopped(
      failures.map((one) => `${one.filename}: ${one.message}`).join("\n"),
    )
  if (code !== 0 && !(code === 1 && found.length > 0)) throw stopped(output)
  return found.filter(({ code: rule }) => rule)
}

/** What `answers-from-fixtures` refuses in each of these files, and where. */
export const lintAnswers = async (
  project: string,
  files: { file: string; text: string }[],
): Promise<{ at: number; why: string }[][]> => {
  const folder = mkdtempSync(join(tmpdir(), "lyro-orval-"))
  try {
    const specifier = new URL("../../src/oxlint/plugin.js", import.meta.url)
    writeFileSync(
      join(folder, ".oxlintrc.json"),
      JSON.stringify({
        categories: { correctness: "off" },
        jsPlugins: [{ name: "lyrolab", specifier: fileURLToPath(specifier) }],
        rules: { "lyrolab/answers-from-fixtures": "error" },
      }),
    )
    const names = new Map<string, string>()
    for (const [index, { file, text }] of files.entries()) {
      const name = `${index}-${basename(file)}`
      names.set(name, file)
      writeFileSync(join(folder, name), text)
    }
    const found = await runOxlint(project, folder, names)
    return files.map(({ file, text }) =>
      found
        .filter(({ filename }) => filename === file)
        .map(({ message, labels: [label] }) => ({
          // Oxlint counts bytes.
          at: Buffer.from(text).toString("utf8", 0, label!.span.offset).length,
          why: message,
        })),
    )
  } finally {
    rmSync(folder, { recursive: true })
  }
}
