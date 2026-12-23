import { globSync } from "node:fs"
import { basename } from "node:path"
import type { ScreensConfig } from "./config.js"
import type { Result } from "./types.js"

const routePattern = (route: string) =>
  new RegExp(`^${route.replace(/\$[^/]+/g, "[^/]+")}/?$`)

export type Coverage = {
  routes: { total: number; missing: string[] }
  sheets: { total: number; missing: string[] }
  components: { total: number; missing: string[] }
}

/** What no shot reached: an indication of the scenarios to write next, never a failure. */
export const coverageOf = (
  { root, routes, components }: ScreensConfig,
  results: Result[],
): Coverage => {
  const all = routes()
  // A static route such as /orders/new also fits /orders/$orderId; the most precise one wins.
  const precise = all.toSorted(
    (a, b) => a.split("$").length - b.split("$").length,
  )
  const reached = new Set(
    results.map(({ path }) =>
      precise.find((route) => routePattern(route).test(path)),
    ),
  )
  const mounted = new Set(results.flatMap((result) => result.components))
  const opened = new Set(results.flatMap(({ dialogs }) => dialogs))
  const names = [
    ...new Set(
      globSync(components, { cwd: root })
        .filter((file) => !/\.(test|spec|stories)\./.test(file))
        .map((file) => basename(file, ".tsx"))
        .filter((name) => /^[A-Z]/.test(name)),
    ),
  ].toSorted()
  const isSheet = (name: string) => /(Sheet|Dialog)$/.test(name)
  const sheets = names.filter(isSheet)
  const others = names.filter((name) => !isSheet(name))
  return {
    routes: {
      total: all.length,
      missing: all.filter((route) => !reached.has(route)),
    },
    sheets: {
      total: sheets.length,
      missing: sheets.filter((name) => !opened.has(name)),
    },
    components: {
      total: others.length,
      missing: others.filter((name) => !mounted.has(name)),
    },
  }
}
