#!/usr/bin/env node
import { runScreens } from "./cli.js"

const done = await runScreens(process.cwd(), process.argv.slice(2)).catch(
  (error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    )
    return false
  },
)
// Vite keeps handles open after it closes.
process.exit(done ? 0 : 1)
