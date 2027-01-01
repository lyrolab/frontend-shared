import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { ARTIFACT } from "./accept.js"
import {
  changeFiles,
  type Journey,
  type Status,
  type Summary,
} from "./results.js"

const MARKS: Record<Status, string> = {
  passed: "✅",
  failed: "❌",
  changed: "🖼️",
  skipped: "⏭️",
}

const LONGEST_ERROR = 12

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`

/** A block of text as it is, whatever it contains. */
const quote = (text: string) => {
  const lines = text.split("\n").slice(0, LONGEST_ERROR)
  return [
    "````text",
    ...lines.map((line) => line.replace(/^````/, " ````")),
    "````",
  ]
    .map((line) => `  ${line}`)
    .join("\n")
}

const counts = ({ app, screens, journeys, pictures }: Summary) => {
  const failed = journeys.done.filter(({ status }) => status === "failed")
  const flaky = journeys.done.filter(({ status }) => status === "flaky")
  const skipped = journeys.done.filter(({ status }) => status === "skipped")
  const added = pictures.changes.filter(({ isNew }) => isNew)
  return {
    App:
      app.status === "failed"
        ? "did not start, or stopped"
        : app.status === "passed"
          ? "started"
          : "not started",
    Screens:
      screens.status === "skipped"
        ? (screens.note ?? "not asked")
        : screens.count === 0
          ? "none captured"
          : `${plural(screens.count, "screen")}, ${screens.broken.length} broken`,
    Journeys:
      journeys.done.length === 0
        ? (journeys.note ?? "not run")
        : [
            plural(journeys.done.length, "journey"),
            `${failed.length} failed`,
            `${flaky.length} passed on the second try`,
            ...(skipped.length > 0 ? [`${skipped.length} skipped`] : []),
            ...(journeys.status === "skipped"
              ? ["the others had no app"]
              : journeys.note
                ? [journeys.note]
                : []),
          ].join(", "),
    Pictures:
      pictures.status === "failed"
        ? "not all known"
        : pictures.status === "skipped"
          ? journeys.status === "failed" || app.status === "failed"
            ? "not all compared"
            : "not compared"
          : `${pictures.changes.length - added.length} changed, ${added.length} new`,
  }
}

const describeJourney = ({ feature, title, place, error }: Journey) =>
  `- **${feature}** journey “${title}” (\`${place}\`)${error ? `\n\n${quote(error)}\n` : ""}`

const section = (title: string, lines: string[]) =>
  lines.length > 0 ? [`## ${title}`, lines.join("\n")] : []

/** The features something is wrong with. */
const featuresToFix = ({ screens, journeys }: Summary) => [
  ...new Set([
    ...screens.broken.map(({ feature }) => feature),
    ...journeys.done
      .filter(({ status }) => status === "failed" || status === "flaky")
      .map(({ feature }) => feature),
  ]),
]

/** What a run found, as Markdown. `run` is the number of the nightly it comes from. */
export const writeReport = (summary: Summary, run?: string) => {
  const { app, screens, journeys, pictures } = summary
  const told = counts(summary)
  const statuses = {
    App: app.status,
    Screens: screens.status,
    Journeys: journeys.status,
    Pictures: pictures.status,
  }
  const rows = Object.entries(statuses).map(
    ([name, status]) =>
      `| ${MARKS[status]} ${name} | ${status} | ${told[name as keyof typeof told]} |`,
  )
  const commands = [
    ...featuresToFix(summary).map(
      (feature) => `- Run ${feature} again: \`pnpm e2e ${feature}\``,
    ),
    ...(run && pictures.changes.length > 0
      ? [`- Accept the new pictures: \`pnpm e2e accept ${run}\``]
      : []),
    ...(run
      ? [
          `- Get the logs, the pictures and any trace: \`gh run download ${run} --name ${ARTIFACT}\``,
        ]
      : []),
  ]
  return [
    ["| | | |", "|---|---|---|", ...rows].join("\n"),
    ...section(
      "The app did not run",
      app.failures.map((failure) => `-\n${quote(failure)}`),
    ),
    ...section("Screens that failed", [
      ...screens.problems.map((problem) => `-\n${quote(problem)}`),
      ...screens.broken.map(
        ({ feature, id, problems }) =>
          `- **${feature}** screen \`${id}\`\n\n${quote(problems.join("\n"))}\n`,
      ),
    ]),
    ...section("Journeys that failed", [
      ...journeys.problems.map((problem) => `-\n${quote(problem)}`),
      ...journeys.done
        .filter(({ status }) => status === "failed")
        .map(describeJourney),
    ]),
    ...section(
      "Journeys that passed on the second try",
      journeys.done
        .filter(({ status }) => status === "flaky")
        .map(describeJourney),
    ),
    ...section(
      "Pictures that changed",
      pictures.changes.map(({ feature, name, isNew }) => {
        const files = changeFiles("", feature, name)
        return isNew
          ? `- **${feature}** \`${name}\` is new: \`${files.now}\``
          : `- **${feature}** \`${name}\`: \`${files.reference}\`, then \`${files.now}\``
      }),
    ),
    ...section("What to do", commands),
  ].join("\n\n")
}

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`)

const image = (folder: string, label: string, file: string) => {
  const path = join(folder, file)
  if (!existsSync(path)) return ""
  const data = readFileSync(path).toString("base64")
  return `<figure><figcaption>${escape(label)}</figcaption><img src="data:image/png;base64,${data}" alt=""></figure>`
}

/** The pictures of the report side by side, in one page that needs no other file. */
export const writePicturePage = (
  { screens, pictures }: Summary,
  folder: string,
) => `<!doctype html>
<meta charset="utf-8"><title>Pictures of the run</title>
<style>
  body { margin: 0; padding: 16px; font: 14px system-ui, sans-serif }
  section { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px }
  figure { margin: 0 } img { width: 100%; border: 1px solid #ccc }
</style>
${pictures.changes
  .map(({ feature, name, isNew }) => {
    const files = changeFiles("", feature, name)
    return `<h2>${escape(`${feature}: ${name}${isNew ? " (new)" : ""}`)}</h2><section>${image(folder, "Before", files.reference)}${image(folder, "Now", files.now)}${image(folder, "Difference", files.difference)}</section>`
  })
  .join("\n")}
${screens.broken
  .map(
    ({ id, problems, file }) =>
      `<h2>${escape(id)}</h2><p>${escape(problems.join("; "))}</p><section>${file ? image(folder, "Screen", file) : ""}</section>`,
  )
  .join("\n")}
`
