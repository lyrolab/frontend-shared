import { readFileSync } from "node:fs"
import { join } from "node:path"
import { samePicture, type Tolerance } from "./pixels.js"
import type { Report } from "./report.js"
import type { Result } from "./types.js"

export type Changes = {
  changed: string[]
  added: string[]
  removed: string[]
  same: number
}

export const readReport = (folder: string) =>
  JSON.parse(readFileSync(join(folder, "report.json"), "utf8")) as Report

const samePictures = (
  earlier: Pick<Result, "file" | "fullFile">,
  result: Result,
  folders: { earlier: string; now: string },
  tolerance: Tolerance,
) =>
  (["file", "fullFile"] as const).every((name) => {
    const before = earlier[name]
    const after = result[name]
    if (!before || !after) return before === after
    return samePicture(
      readFileSync(join(folders.earlier, before)),
      readFileSync(join(folders.now, after)),
      tolerance,
    )
  })

/** Which screens look different from an earlier run's. `whole` says this run left no screen out. */
export const compareWith = (
  report: Report,
  results: Result[],
  whole: boolean,
  folders: { earlier: string; now: string },
  tolerance: Tolerance,
): Changes => {
  const before = new Map(report.shots.map((shot) => [shot.id, shot]))
  const added = results.filter(({ id }) => !before.has(id))
  const changed = results.filter((result) => {
    const earlier = before.get(result.id)
    if (!earlier) return false
    if (result.hash === null || earlier.hash === null) return true
    return (
      earlier.hash !== result.hash &&
      !samePictures(earlier, result, folders, tolerance)
    )
  })
  const kept = new Set(results.map(({ id }) => id))
  return {
    changed: changed.map(({ id }) => id),
    added: added.map(({ id }) => id),
    removed: whole ? [...before.keys()].filter((id) => !kept.has(id)) : [],
    same: results.length - added.length - changed.length,
  }
}
