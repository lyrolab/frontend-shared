import type { Browser } from "@playwright/test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import type { Changes } from "./compare.js"
import type { Coverage } from "./coverage.js"
import type { ScreensConfig } from "./config.js"
import { BROKEN, type Result } from "./types.js"

export type Report = {
  /** The scenario files that could not load, each with the reason. */
  unreadable: string[]
  shots: Result[]
  coverage: Coverage | null
  changes: Changes | null
  sheets: string[]
}

const PER_SHEET = { narrow: 18, wide: 9 }

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`)

const page = (
  shots: Result[],
  columns: number,
  linked: boolean,
) => `<!doctype html>
<meta charset="utf-8"><title>Screens</title>
<style>
  body { margin: 0; padding: 16px; background: #fff; font: 13px system-ui, sans-serif; color: #111 }
  main { display: grid; grid-template-columns: repeat(${columns}, minmax(0, 1fr)); gap: 16px }
  figure { margin: 0 } img { width: 100%; display: block; border: 1px solid #ccc }
  figcaption { margin-bottom: 4px; overflow-wrap: anywhere } b { color: #b00020 }
</style>
<main>${shots
  .map(({ id, file, fullFile, problems }) => {
    const image = `<img src="${escape(encodeURI(file ?? ""))}" alt="" ${linked ? 'loading="lazy"' : ""}>`
    const flagged = problems.map(({ kind }) => kind).join(", ")
    return `<figure><figcaption>${escape(id)} <b>${escape(flagged)}</b></figcaption>${
      linked
        ? `<a href="${escape(encodeURI(fullFile ?? file ?? ""))}">${image}</a>`
        : image
    }</figure>`
  })
  .join("")}</main>`

const chunk = <T>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

/** One picture per section and viewport with its screens side by side. */
export const writeSheets = async (
  browser: Browser,
  { viewports, themes }: ScreensConfig,
  results: Result[],
  out: string,
) => {
  const taken = results.filter(({ file }) => file)
  const groups = new Map<string, Result[]>()
  const [firstTheme] = Object.keys(themes)
  for (const shot of taken) {
    const theme = shot.theme === firstTheme ? "" : `.${shot.theme}`
    const name = `${shot.section}.${shot.viewport}.${shot.language}${theme}`
    groups.set(name, [...(groups.get(name) ?? []), shot])
  }
  const files: string[] = []
  const tab = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  for (const [name, shots] of groups) {
    const narrow = (viewports[shots[0]?.viewport ?? ""]?.width ?? 0) < 700
    const parts = chunk(shots, narrow ? PER_SHEET.narrow : PER_SHEET.wide)
    for (const [index, part] of parts.entries()) {
      const html = join(out, "sheet.html")
      writeFileSync(html, page(part, narrow ? 6 : 3, false))
      await tab.goto(pathToFileURL(html).href)
      const file = `sheet.${name}${parts.length > 1 ? `.${index + 1}` : ""}.png`
      await tab.screenshot({ path: join(out, file), fullPage: true })
      files.push(file)
    }
  }
  await tab.close()
  return files
}

export const writeReport = (out: string, report: Report) => {
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2))
  writeFileSync(join(out, "index.html"), page(report.shots, 4, true))
}

/** Says a problem once, with the screens that share it. */
const describeProblems = (shots: Result[]) => {
  const lines = new Map<string, string[]>()
  for (const { id, problems } of shots)
    for (const { kind, detail } of problems) {
      const line = `${BROKEN.has(kind) ? "✗" : "·"} ${kind}: ${detail}`
      lines.set(line, [...(lines.get(line) ?? []), id])
    }
  return [...lines].map(
    ([line, ids]) =>
      `  ${line}\n      ${ids.length > 3 ? `${ids.slice(0, 3).join(", ")} and ${ids.length - 3} more` : ids.join(", ")}`,
  )
}

const list = (names: string[]) =>
  names.length > 12
    ? `${names.slice(0, 12).join(", ")} and ${names.length - 12} more in report.json`
    : names.join(", ")

export const describeReport = ({ shots, coverage, changes }: Report) => {
  const flagged = shots.filter(({ problems }) => problems.length)
  const broken = brokenShots(shots)
  return [
    `${shots.length} screens, ${broken.length} broken, ${flagged.length - broken.length} worth a look`,
    ...describeProblems(flagged),
    ...(changes
      ? [
          `${changes.changed.length} changed, ${changes.added.length} new, ${changes.same} the same${changes.removed.length ? `, ${changes.removed.length} gone` : ""}`,
          ...[...changes.changed, ...changes.added].map((id) => `  ~ ${id}`),
        ]
      : []),
    ...(coverage
      ? Object.entries(coverage).map(
          ([name, { total, missing }]) =>
            `${name}: ${total - missing.length} of ${total} shown${missing.length ? `. Not yet: ${list(missing)}` : ""}`,
        )
      : []),
  ].join("\n")
}

export const brokenShots = (shots: Result[]) =>
  shots.filter(({ problems }) => problems.some(({ kind }) => BROKEN.has(kind)))
