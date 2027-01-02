import { existsSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"

const FEATURES = "e2e/features"

/** The repository's `e2e/features`, seen from any folder inside it. */
export const findFeatures = (from: string): string | undefined => {
  const found = join(from, FEATURES)
  if (existsSync(found)) return found
  const parent = dirname(from)
  // A checkout can sit inside another one, whose features are not its own.
  return existsSync(join(from, ".git")) || parent === from
    ? undefined
    : findFeatures(parent)
}

/** The names of the features that have `file`. */
export const featuresWith = (
  folder: string | undefined,
  file: string,
): string[] =>
  folder
    ? readdirSync(folder)
        .filter((name) => existsSync(join(folder, name, file)))
        .toSorted()
    : []
