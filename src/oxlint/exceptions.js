import process from "node:process"
import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative } from "node:path"

/** How many reports of each rule each file keeps: `{ "no-old-client": { "src/a.ts": 2 } }`. */
export const EXCEPTIONS_FILE = "lint-exceptions.json"

/** Set while `lyro-orval exceptions` counts: every report then shows. */
export const COUNTING = "LYRO_ORVAL_COUNTING"

const lists = new Map()

const readList = (file) => {
  const { mtimeMs } = statSync(file)
  if (lists.get(file)?.mtimeMs !== mtimeMs)
    lists.set(file, { mtimeMs, list: JSON.parse(readFileSync(file, "utf8")) })
  return lists.get(file).list
}

/** The exceptions of a file, from the list in the nearest folder above it. */
const allowedIn = (filename, rule) => {
  for (let folder = dirname(filename); ; folder = dirname(folder)) {
    const file = join(folder, EXCEPTIONS_FILE)
    if (existsSync(file))
      return (
        readList(file)[rule]?.[
          relative(folder, filename).replaceAll("\\", "/")
        ] ?? 0
      )
    if (existsSync(join(folder, ".git")) || dirname(folder) === folder) return 0
  }
}

/** Gives a rule its exceptions: it reports a file that has more than its list says, or fewer. */
export const withExceptions = (name, rule) => ({
  ...rule,
  create(context) {
    if (process.env[COUNTING]) return rule.create(context)
    const reports = []
    // A rule only reads its context, so it can read it through another object.
    const listener = rule.create(
      Object.create(context, {
        report: { value: (report) => reports.push(report) },
      }),
    )
    const exit = (program) => {
      const allowed = allowedIn(context.filename, name)
      const { length } = reports
      if (length > allowed)
        for (const report of reports)
          context.report({
            ...report,
            message: allowed
              ? `${report.message} This file has ${length} of these, and ${EXCEPTIONS_FILE} allows ${allowed}.`
              : report.message,
          })
      else if (length < allowed)
        context.report({
          node: program,
          message: `This file has ${length} of the ${allowed} exceptions ${EXCEPTIONS_FILE} gives it. Run \`lyro-orval exceptions\` to lower the list.`,
        })
    }
    return { ...listener, "Program:exit": exit }
  },
})
