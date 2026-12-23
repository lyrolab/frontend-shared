import { globSync } from "node:fs"
import { basename } from "node:path"
import type { ScreensConfig } from "./config.js"
import { OVERLAY } from "./inspect.js"
import type { Result } from "./types.js"

/** `/files/*`, or `/files/$` as TanStack Router writes it: a route for every path under one. */
const CATCH_ALL = /\/?(\*|\$)$/

const routePattern = (route: string) => {
  const path = route
    .replace(CATCH_ALL, "")
    .replace(/[.*+?^()|[\]\\]/g, "\\$&")
    .replace(/\$[^/]+/g, "[^/]+")
  return new RegExp(`^${path}${CATCH_ALL.test(route) ? "(/.*)?" : "/?"}$`)
}

/** The most precise first: a static route, then one with parameters, then a catch-all. */
const byPrecision = (a: string, b: string) =>
  Number(CATCH_ALL.test(a)) - Number(CATCH_ALL.test(b)) ||
  (CATCH_ALL.test(a) ? b.split("/").length - a.split("/").length : 0) ||
  a.split("$").length - b.split("$").length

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
  const precise = all.toSorted(byPrecision)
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
  const sheets = names.filter((name) => OVERLAY.test(name))
  const others = names.filter((name) => !OVERLAY.test(name))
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
