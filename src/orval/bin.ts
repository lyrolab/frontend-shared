#!/usr/bin/env node
import { relative, resolve } from "node:path"
import { parseArgs } from "node:util"

import { findCommand, runCommand } from "../e2e/command.js"
import { checkExceptions, updateExceptions } from "./exceptions.js"

const USAGE = `lyro-orval check [folders…]      Generate the client again, and fail if it is not the committed one
                                (default: src/api/generated)

lyro-orval rewrite [files…]     Turn handwritten MSW handlers into calls of Orval's
  --client <folder>             The generated client (default: src/api/generated)
  --fixtures <folder>           The fake data (default: fixtures)
  --dry-run                     Say what it would do, and write nothing

lyro-orval exceptions           Write the list of present exceptions to the lint rules, then lower it
  --since <commit>              Only check that none was added since a commit`

const STATES = {
  done: "Done",
  answer: "Generated, with an answer left to move to a fixture",
  untouched: "Left as they are",
}

const rewriteFiles = async (args: string[]) => {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      client: { type: "string", default: "src/api/generated" },
      fixtures: { type: "string", default: "fixtures" },
      "dry-run": { type: "boolean", default: false },
    },
  })
  // TypeScript is slow to load, and only this command needs it.
  const { rewrite, writeFiles } = await import("./rewrite/index.js")
  const folder = process.cwd()
  const { files, found, loose } = await rewrite({
    folder,
    ...(positionals.length && {
      files: positionals.map((file) => resolve(file)),
    }),
    client: resolve(values.client),
    fixtures: resolve(values.fixtures),
  })

  for (const [state, title] of Object.entries(STATES)) {
    const handlers = found.filter((handler) => handler.state === state)
    console.log(`${title}: ${handlers.length} of ${found.length} handlers`)
    for (const { file, line, what, reasons } of handlers) {
      const name = relative(folder, file)
      console.log(`  ${name}:${line}  ${what.replaceAll(/\s+/g, " ")}`)
      for (const reason of reasons)
        console.log(`    ${name}:${reason.line}  ${reason.why}`)
    }
  }
  if (loose.length > 0)
    console.log(`Outside of any handler, left to move: ${loose.length}`)
  for (const { file, line, why } of loose)
    console.log(`  ${relative(folder, file)}:${line}  ${why}`)
  if (values["dry-run"] || files.size === 0) return
  writeFiles(files)
  try {
    await runCommand([findCommand(folder, "oxfmt"), ...files.keys()], {
      cwd: folder,
      quiet: true,
    })
  } catch {
    console.log("Format the files it wrote: oxfmt is not installed here.")
  }
}

const checkClient = async (args: string[]) => {
  const cwd = process.cwd()
  const { positionals } = parseArgs({ args, allowPositionals: true })
  const folders = positionals.length ? positionals : ["src/api/generated"]
  const { code } = await runCommand([findCommand(cwd, "orval")], { cwd })
  if (code !== 0) throw new Error("orval failed")
  const status = ["status", "--porcelain", "--ignored", "--untracked-files=all"]
  const git = await runCommand(["git", ...status, "--", ...folders], {
    cwd,
    quiet: true,
  })
  if (git.code !== 0) throw new Error(`git status failed:\n${git.output}`)
  const { stdout } = git
  if (stdout)
    throw new Error(
      `The committed client is not what Orval makes of the description:\n${stdout}Run orval, and commit what it writes.`,
    )
}

const run = async ([command, ...args]: string[]) => {
  if (command === "check") return checkClient(args)
  if (command === "rewrite") return rewriteFiles(args)
  if (command === "exceptions") {
    const { values } = parseArgs({
      args,
      options: { since: { type: "string" } },
    })
    const folder = process.cwd()
    console.log(
      values.since
        ? checkExceptions(folder, values.since)
        : await updateExceptions(folder),
    )
    return
  }
  console.log(USAGE)
  if (command !== undefined && command !== "--help") process.exitCode = 1
}

try {
  await run(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
