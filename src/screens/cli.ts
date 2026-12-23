import { existsSync, lstatSync, mkdirSync, rmSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { buildApp } from "./build.js"
import { captureAll, launchBrowser } from "./capture.js"
import { compareWith, readReport } from "./compare.js"
import {
  resolveConfig,
  type App,
  type ScreensConfig,
  type ScreensOptions,
} from "./config.js"
import { createContract } from "./contract.js"
import { coverageOf } from "./coverage.js"
import { loadScenarios } from "./load.js"
import {
  brokenShots,
  describeReport,
  writeReport,
  writeSheets,
} from "./report.js"
import { serve } from "./serve.js"

const HELP = `lyro-screens [name…] [options]

Captures the app's screens with mocked data into .screens/latest: one PNG per screen, one
contact sheet per section, index.html and report.json.

  name…              only the screens with one of these names: a section (today), a scenario
                     (today.full, add-menu) or a whole id (section.scenario.viewport.language,
                     then .theme when it is not the default one)
  --out <dir>        where to write, instead of .screens/latest
  --compare <dir>    say which screens look different from the run in <dir>
  --languages en,fr  every screen in these languages, instead of the ones each scenario asks for
  --viewports phone  only these viewports
  --themes light,dark
                     every screen in these themes, instead of the ones each scenario asks for
  --jobs <n>         screens captured at once
  --no-build         reuse the last build of the app
  --list             print the screens and stop
`

const say = (text: string) => process.stdout.write(`${text}\n`)

const readOptions = (args: string[]) =>
  parseArgs({
    args,
    allowPositionals: true,
    allowNegative: true,
    options: {
      out: { type: "string" },
      compare: { type: "string" },
      languages: { type: "string" },
      viewports: { type: "string" },
      themes: { type: "string" },
      jobs: { type: "string" },
      build: { type: "boolean", default: true },
      list: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  })

const readConfig = async (root: string) => {
  const file = join(root, "screens/screens.config.ts")
  if (!existsSync(file)) throw new Error(`No ${file}`)
  // Node reads TypeScript in a package without a "type" all the same, and says so on every run.
  const { emitWarning } = process
  process.emitWarning = ((warning: string, ...rest: unknown[]) => {
    const [options] = rest as [{ code?: string } | undefined]
    if (options?.code !== "MODULE_TYPELESS_PACKAGE_JSON")
      Reflect.apply(emitWarning, process, [warning, ...rest])
  }) as typeof emitWarning
  const { default: options } = (await import(pathToFileURL(file).href).finally(
    () => {
      process.emitWarning = emitWarning
    },
  )) as { default?: ScreensOptions }
  if (!options) throw new Error(`${file} has no default export`)
  return resolveConfig(root, options)
}

/** A name starts at the start of an id or after a dot: `full` finds today.full, not today.careful. */
const named = (id: string, words: string[]) =>
  words.length === 0 || words.some((word) => `.${id}`.includes(`.${word}`))

const startApp = async ({ app, root }: ScreensConfig, reuse: boolean) => {
  const dist = join(root, ".screens/app")
  const started: App = app
    ? await app({ root, dist })
    : { dist, entry: "index.html" }
  if ("origin" in started) return { ...started, address: null }
  if (!app && !(reuse && existsSync(join(started.dist, "index.html"))))
    await buildApp(root, started.dist)
  return serve(started.dist, started.entry)
}

/** The pictures an earlier run's report lists, none when there is no report a run wrote. */
const picturesIn = (out: string): unknown[] => {
  try {
    const { shots, sheets } = readReport(out)
    return [
      ...sheets,
      ...shots.flatMap(({ file, fullFile }) => [file, fullFile]),
    ]
  } catch {
    return []
  }
}

/** Takes away the pictures an earlier run left in the folder, and no other file. */
const removePictures = (out: string) => {
  for (const file of picturesIn(out)) {
    if (typeof file !== "string" || !file.endsWith(".png")) continue
    const picture = resolve(out, file)
    if (
      picture.startsWith(join(out, "/")) &&
      lstatSync(picture, { throwIfNoEntry: false })?.isFile()
    )
      rmSync(picture)
  }
}

const jobsOf = (asked: string | undefined) => {
  if (asked === undefined)
    return Math.min(8, Math.max(2, Math.floor(availableParallelism() / 2)))
  const jobs = Number(asked)
  if (!Number.isInteger(jobs) || jobs < 1)
    throw new Error(`--jobs needs a whole number, not ${asked}`)
  return jobs
}

const chosen = (
  option: string,
  asked: string | undefined,
  known: Record<string, unknown>,
) => {
  const names = asked?.split(",") ?? null
  for (const name of names ?? [])
    if (!Object.hasOwn(known, name))
      throw new Error(
        `--${option} knows ${Object.keys(known).join(", ")}, not ${name}`,
      )
  return names
}

/** Runs what closes a server, a browser or a loader, on the way out and when the run is stopped. */
const createCleanup = () => {
  const closing: (() => unknown)[] = []
  const closeAll = async () => {
    await Promise.allSettled(closing.splice(0).map(async (close) => close()))
  }
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => {
      void closeAll().finally(() => process.exit(1))
    })
  return { add: (close: () => unknown) => closing.push(close), closeAll }
}

const capture = async (
  root: string,
  { values, positionals }: ReturnType<typeof readOptions>,
  cleanup: ReturnType<typeof createCleanup>,
) => {
  const start = performance.now()
  const config = await readConfig(root)
  // pnpm runs the script in the package; a path is relative to where the command was typed.
  const from = process.env.INIT_CWD ?? root
  const out = resolve(from, values.out ?? join(root, ".screens/latest"))
  const earlierFolder = values.compare ? resolve(from, values.compare) : null
  if (earlierFolder === out)
    throw new Error("--compare needs another folder than --out")
  const jobs = jobsOf(values.jobs)
  const languages = chosen("languages", values.languages, config.languages)
  const viewports = chosen("viewports", values.viewports, config.viewports)
  const themes = chosen("themes", values.themes, config.themes)
  const contract = config.api.contract
    ? createContract(resolve(root, config.api.contract))
    : null
  const earlier = earlierFolder ? readReport(earlierFolder) : null

  // One after the other: a build keeps this process busy for longer than Vite lets a module load.
  const scenarios = await loadScenarios(config)
  cleanup.add(() => scenarios.close())
  const app = values.list ? null : await startApp(config, !values.build)
  if (app) cleanup.add(() => app.close())
  for (const reason of scenarios.unreadable) say(`✗ ${reason}`)
  const all = scenarios.planShots(
    languages,
    viewports ?? Object.keys(config.viewports),
    themes,
  )
  const plans = all.filter(({ id }) => named(id, positionals))
  if (!app || plans.length === 0) {
    say(plans.map(({ id }) => id).join("\n") || "No screen has that name")
    return plans.length > 0 && scenarios.unreadable.length === 0
  }

  if (values.out) removePictures(out)
  else rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const origin = "origin" in app ? app.origin : config.origin
  const browser = await launchBrowser(origin, app.address)
  cleanup.add(() => browser.close())
  const shots = await captureAll(browser, plans, jobs, {
    config,
    origin,
    contract,
    out,
    translate: scenarios.translate,
  })
  const everyTheme =
    !themes || Object.keys(config.themes).every((name) => themes.includes(name))
  const whole =
    positionals.length === 0 && !languages && !viewports && everyTheme
  const report = {
    shots,
    coverage: whole ? coverageOf(config, shots) : null,
    changes:
      earlier && earlierFolder
        ? compareWith(
            earlier,
            shots,
            whole,
            { earlier: earlierFolder, now: out },
            config.tolerance,
          )
        : null,
    sheets: await writeSheets(browser, config, shots, out),
  }
  writeReport(out, report)
  say(describeReport(report))
  const shown = relative(from, out)
  say(
    `${shown.startsWith("..") ? out : shown} in ${Math.round((performance.now() - start) / 1000)} s`,
  )
  return brokenShots(shots).length === 0 && scenarios.unreadable.length === 0
}

/** Captures the app in `root` as `args` ask. Says whether every picture can be used. */
export const runScreens = async (root: string, args: string[]) => {
  const options = readOptions(args)
  if (options.values.help) {
    say(HELP)
    return true
  }
  // Vite's server for the scenarios would name this a development run, and the app's build follow it.
  process.env.NODE_ENV = "production"
  const cleanup = createCleanup()
  try {
    return await capture(root, options, cleanup)
  } finally {
    await cleanup.closeAll()
  }
}
