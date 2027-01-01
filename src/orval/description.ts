import { existsSync } from "node:fs"
import { dirname, join } from "node:path"

const BACK_ENDS = [
  "packages/backend",
  "packages/server",
  "apps/backend",
  "apps/server",
  "backend",
  "server",
  "api",
]

/** The back end's `openapi.json`: in a package beside `from`, or beside a folder above it. */
export const findDescription = (from: string): string => {
  for (let folder = from; ; folder = dirname(folder)) {
    for (const backEnd of BACK_ENDS) {
      const file = join(folder, backEnd, "openapi.json")
      if (existsSync(file)) return file
    }
    // A repository's own root ends the search, so that it never finds a neighbour's.
    if (existsSync(join(folder, ".git")) || dirname(folder) === folder)
      throw new Error(
        `No openapi.json in a back-end package (${BACK_ENDS.join(", ")}) from ${from} up. Pass its path.`,
      )
  }
}
