import { readFileSync } from "node:fs"
import { join } from "node:path"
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

/** Which screens look different from an earlier run's. `whole` says this run left no screen out. */
export const compareWith = (
  report: Report,
  results: Result[],
  whole: boolean,
): Changes => {
  const hashes = new Map(report.shots.map(({ id, hash }) => [id, hash]))
  const added = results.filter(({ id }) => !hashes.has(id))
  const changed = results.filter(
    ({ id, hash }) =>
      hashes.has(id) && (hash === null || hashes.get(id) !== hash),
  )
  const kept = new Set(results.map(({ id }) => id))
  return {
    changed: changed.map(({ id }) => id),
    added: added.map(({ id }) => id),
    removed: whole ? [...hashes.keys()].filter((id) => !kept.has(id)) : [],
    same: results.length - added.length - changed.length,
  }
}
