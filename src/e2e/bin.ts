#!/usr/bin/env node
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

// The run lives in a process of its own, out of reach of what stops this one: a Ctrl-C, a closed
// terminal, a kill. It sees its input end, whatever the reason, and puts the environment back.
const run = spawn(
  process.execPath,
  [fileURLToPath(new URL("run.js", import.meta.url)), ...process.argv.slice(2)],
  { detached: true, stdio: ["pipe", "inherit", "inherit"] },
)
run.stdin.on("error", () => {})
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => run.stdin.end())
run.once("exit", (code) => process.exit(code ?? 1))
