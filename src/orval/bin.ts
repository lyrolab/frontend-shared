#!/usr/bin/env node
import { relative, resolve } from "node:path"
import { parseArgs } from "node:util"

import { findCommand, runCommand } from "../e2e/command.js"
import { checkExceptions, updateExceptions } from "./exceptions.js"

const USAGE = `lyro-orval check [folders…]      Generate the client again, and fail if it is not the committed one
                                (default: src/api/generated)

lyro-orval rewrite [files…]     Turn handwritten MSW handlers into calls of Orval's
  --base <address>              What comes before the API's paths in handlers (default: /api, and nothing)
  --client <folder>             The generated client (default: src/api/generated)
  --fixtures <folder>           The fake data (default: fixtures)
  --dry-run                     Say what it would do, and write nothing

lyro-orval exceptions           Write the list of present exceptions to the lint rules, then lower it
  --since <commit>              Only check that none was added since a commit`

const rewriteFiles = async (args: string[]) => {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      base: { type: "string", multiple: true },
      client: { type: "string", default: "src/api/generated" },
      fixtures: { type: "string", default: "fixtures" },
      "dry-run": { type: "boolean", default: false },
    },
  })
  // TypeScript is slow to load, and only this command needs it.
  const { rewrite, writeFiles } = await import("./rewrite/index.js")
  const folder = process.cwd()
  const { files, found } = rewrite({
    folder,
    ...(positionals.length && {
      files: positionals.map((file) => resolve(file)),
    }),
    client: resolve(values.client),
    fixtures: resolve(values.fixtures),
    bases: (values.base ?? ["/api", ""]).map((base) => base.replace(/\/$/, "")),
  })

  const left = found.filter(({ refused }) => refused !== undefined)
  for (const { file, line, what, refused } of left)
    console.log(
      `${relative(folder, file)}:${line}  ${what.replaceAll(/\s+/g, " ")}\n  left: ${refused}`,
    )
  for (const kind of ["handler", "answer"] as const) {
    const all = found.filter((one) => one.kind === kind)
    const done = all.filter(({ refused }) => refused === undefined)
    console.log(
      `${done.length} of ${all.length} ${kind === "handler" ? "handlers rewritten" : "answers moved to fixtures"}`,
    )
  }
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
  const { stdout } = await runCommand(
    ["git", "status", "--porcelain", "--ignored", "--", ...folders],
    { cwd, quiet: true },
  )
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
