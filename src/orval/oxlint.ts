import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { extname, join } from "node:path"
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

/** All that a project's Oxlint reports in a folder, without the list of exceptions. */
export const runOxlint = async (
  project: string,
  cwd = project,
): Promise<Diagnostic[]> => {
  const { code, stdout } = await runCommand(
    [findCommand(project, "oxlint"), "--format", "json"],
    { cwd, env: { [COUNTING]: "true" }, quiet: true },
  )
  if (!stdout.startsWith("{"))
    throw new Error(`oxlint stopped with code ${code}:\n${stdout}`)
  return (JSON.parse(stdout) as { diagnostics: Diagnostic[] }).diagnostics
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
    const names = files.map(({ file }, index) => `${index}${extname(file)}`)
    for (const [index, { text }] of files.entries())
      writeFileSync(join(folder, names[index]!), text)
    const found = await runOxlint(project, folder)
    return files.map(({ text }, index) =>
      found
        .filter(({ filename }) => filename === names[index])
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
