import { createHash } from "node:crypto"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const isAlive = (pid: number) => {
  try {
    return pid > 0 && process.kill(pid, 0)
  } catch {
    return false
  }
}

/** One run at a time: a second one would take the fakes of the first for the way things were. */
export const takeTurn = (e2e: string) => {
  const name = createHash("sha256").update(e2e).digest("hex").slice(0, 16)
  const file = join(tmpdir(), `lyro-e2e-${name}.pid`)
  try {
    writeFileSync(file, String(process.pid), { flag: "wx" })
  } catch {
    const pid = Number(readFileSync(file, "utf8"))
    if (isAlive(pid))
      throw new Error(
        `Another \`pnpm e2e\` runs here, or puts the environment back (process ${pid}). Delete ${file} if that is not so.`,
      )
    writeFileSync(file, String(process.pid))
  }
  return () => rmSync(file, { force: true })
}
