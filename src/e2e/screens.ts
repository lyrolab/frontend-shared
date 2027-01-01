import { copyFileSync, existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { readReport } from "../screens/compare.js"
import { brokenShots } from "../screens/report.js"
import { BROKEN } from "../screens/types.js"
import { findCommand, lastLines, runCommand } from "./command.js"
import type { PartResult } from "./results.js"
import { findFrontend } from "./settings.js"

/** The pictures of broken screens, beside the whole set: a nightly keeps these alone. */
const BROKEN_SCREENS = "broken-screens"

/**
 * Captures the screens of these features, or of the whole app. With features that have none, only
 * checks that the app has some.
 */
export const runScreens = async (
  e2e: string,
  frontend: string,
  asked: string[],
  withScreens: string[],
  results: string,
  nightly: boolean,
  signal: AbortSignal,
): Promise<NonNullable<PartResult["screens"]>> => {
  const out = join(results, "screens")
  let root: string
  let command: string
  try {
    root = findFrontend(e2e, frontend)
    command = findCommand(root, "lyro-screens")
  } catch (error) {
    return { count: 0, broken: [], problems: [(error as Error).message] }
  }
  const features = asked.filter((name) => withScreens.includes(name))
  if (asked.length > 0 && features.length === 0) {
    const { code, output } =
      withScreens.length > 0
        ? { code: 0, output: "" }
        : await runCommand([command, "--list"], {
            cwd: root,
            signal,
            quiet: true,
          })
    return {
      count: 0,
      broken: [],
      ...(code === 0
        ? { skipped: `no screens.ts in ${asked.join(", ")}`, problems: [] }
        : { problems: [lastLines(output)] }),
    }
  }
  // The machine of a nightly is new, and has no browser.
  if (nightly && process.env.CI)
    await runCommand(
      [
        findCommand(root, "playwright"),
        ..."install --with-deps --only-shell chromium".split(" "),
      ],
      { cwd: root, signal },
    )
  const chosen = features.length > 0 ? ["--features", features.join(",")] : []
  const { code, output } = await runCommand(
    [command, ...chosen, "--out", out],
    { cwd: root, signal },
  )
  if (!existsSync(join(out, "report.json"))) {
    return { count: 0, broken: [], problems: [lastLines(output)] }
  }
  const { shots, unreadable } = readReport(out)
  const broken = brokenShots(shots).map(
    ({ feature, section, id, file, problems }) => {
      if (file) {
        mkdirSync(join(results, BROKEN_SCREENS), { recursive: true })
        copyFileSync(join(out, file), join(results, BROKEN_SCREENS, file))
      }
      return {
        feature: feature ?? section,
        id,
        problems: problems
          .filter(({ kind }) => BROKEN.has(kind))
          .map(({ kind, detail }) => `${kind}: ${detail}`),
        ...(file && { file: join(BROKEN_SCREENS, file) }),
      }
    },
  )
  const isTold = broken.length > 0 || unreadable.length > 0
  return {
    count: shots.length,
    broken,
    problems:
      code !== 0 && !isTold
        ? ["lyro-screens stopped before its end."]
        : unreadable,
  }
}
