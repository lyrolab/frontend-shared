import type { RequestHandler } from "msw"
import { globSync } from "node:fs"
import { join, relative } from "node:path"
import { createServer } from "vite"
import type { ScreensConfig } from "./config.js"
import { takeOpened } from "./opened.js"
import type { MockServer, Scenario, ScreensSetup, Section } from "./scenario.js"
import type { Shot, ShotPlan } from "./types.js"

type Served = MockServer & { listHandlers: () => RequestHandler[] }

const LONGEST_SETUP = 2000

const STAND_INS = {
  "msw/node": new URL("stand-ins/msw-node.js", import.meta.url).href,
  vitest: new URL("stand-ins/vitest.js", import.meta.url).href,
}

const nextTurn = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve)
  })

/** Lets a scenario serve its data, until it is done or a helper opened a page. */
const openScenario = async (
  { server, defaults }: ScreensSetup,
  scenario: Scenario,
  language: string,
) => {
  server.resetHandlers()
  takeOpened()
  server.use(...(defaults?.({ language }) ?? []))
  const setup = { done: false, error: null as Error | null }
  void Promise.resolve()
    .then(() => scenario.open?.({ language }))
    .then(
      () => {
        setup.done = true
      },
      (error: unknown) => {
        setup.error = error instanceof Error ? error : new Error(String(error))
      },
    )
  const end = performance.now() + LONGEST_SETUP
  for (;;) {
    await nextTurn()
    if (setup.error) throw setup.error
    const opened = takeOpened()
    if (opened || setup.done) return opened
    if (performance.now() > end)
      throw new Error("The scenario never opened a page")
  }
}

const createPlanner = (
  config: ScreensConfig,
  setup: ScreensSetup,
  sections: Section[],
) => {
  // The handlers live in one shared server, so scenarios set themselves up one at a time.
  let turn: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(run: () => Promise<T>) => {
    const result = turn.then(run)
    turn = result.catch(() => {})
    return result
  }

  const [firstTheme = "light"] = Object.keys(config.themes)
  // The default theme goes unsaid, so an app that gains a second one keeps its screens' names.
  const suffixOf = (theme: string) => (theme === firstTheme ? [] : [theme])

  const planShot = (
    section: Section,
    [name, scenario]: [string, Scenario],
    language: string,
    viewport: string,
    theme: string,
  ): ShotPlan => {
    const identity = {
      id: [section.name, name, viewport, language, ...suffixOf(theme)].join(
        ".",
      ),
      section: section.name,
      scenario: name,
      language,
      viewport,
      theme,
    }
    return {
      ...identity,
      prepare: () =>
        inTurn(async (): Promise<Shot> => {
          const opened = await openScenario(setup, scenario, language)
          const path = scenario.path ?? opened?.path
          if (!path) throw new Error("The scenario has no path")
          return {
            ...identity,
            path,
            signedIn: scenario.signedIn ?? opened?.signedIn ?? true,
            now: scenario.now ?? config.now,
            expects: scenario.expects ?? "content",
            storage: { ...config.themes[theme]?.storage, ...scenario.storage },
            handlers: [...(setup.server as Served).listHandlers()],
            act: scenario.act,
          }
        }),
    }
  }

  const [first = "en"] = Object.keys(config.languages)
  return (
    languages: string[] | null,
    viewports: string[],
    themes: string[] | null,
  ): ShotPlan[] =>
    sections.flatMap((section) =>
      Object.entries(section.scenarios).flatMap((entry) =>
        viewports
          .filter((viewport) => entry[1].viewports?.includes(viewport) ?? true)
          .flatMap((viewport) =>
            (languages ?? entry[1].languages ?? [first]).flatMap((language) =>
              (themes ?? entry[1].themes ?? [firstTheme]).map((theme) =>
                planShot(section, entry, language, viewport, theme),
              ),
            ),
          ),
      ),
    )
}

/** Loads the app's scenarios with its specs' helpers, standing in for what only a test run provides. */
export const loadScenarios = async (config: ScreensConfig) => {
  const { root } = config
  const standIns: Record<string, string> = {
    ...STAND_INS,
    ...Object.fromEntries(
      Object.entries(config.standIns ?? {}).map(([name, file]) => [
        name,
        join(root, file),
      ]),
    ),
  }
  // An app's i18n names the document after its language, and its modules may read
  // their configuration or the address from `window` as they load.
  const document = { documentElement: {}, title: "" }
  Object.assign(globalThis, {
    document,
    window: { ...config.globals, document, location: new URL(config.origin) },
  })
  const vite = await createServer({
    ...config.vite,
    root,
    configFile: false,
    logLevel: "error",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    resolve: { tsconfigPaths: true, ...config.vite?.resolve },
    plugins: [
      ...(config.vite?.plugins ?? []),
      {
        name: "screens-stand-ins",
        enforce: "pre",
        // Rewritten rather than resolved: Vite leaves packages to Node before it asks a plugin.
        transform: (code, id) =>
          id.startsWith(root) && !id.includes("/node_modules/")
            ? code.replace(
                /\bfrom (["'])([^"'\n]+)\1/g,
                (match, _quote, name: string) =>
                  Object.hasOwn(standIns, name)
                    ? `from ${JSON.stringify(standIns[name])}`
                    : match,
              )
            : undefined,
      },
    ],
  })
  const load = async <T>(file: string) =>
    (await vite.ssrLoadModule(join(root, file))) as { default?: T }

  const { default: setup } = await load<ScreensSetup>("screens/setup.ts")
  if (!setup) throw new Error("screens/setup.ts has no default export")
  const files = globSync("screens/scenarios/**/*.ts", { cwd: root }).toSorted()
  const sections: Section[] = []
  const unreadable: string[] = []
  for (const file of files) {
    try {
      const { default: section } = await load<Section>(file)
      if (section) sections.push(section)
      else
        unreadable.push(
          `${relative(root, join(root, file))}: no default export`,
        )
    } catch (error) {
      unreadable.push(`${file}: ${String(error)}`)
    }
  }
  const translators = new Map<
    string,
    ReturnType<NonNullable<ScreensSetup["translator"]>>
  >()
  return {
    planShots: createPlanner(config, setup, sections),
    /** The scenario files that could not load, each with the reason. */
    unreadable,
    translate: (language: string) => {
      const known = translators.get(language)
      if (known) return known
      if (!setup.translator)
        throw new Error("screens/setup.ts gives no translator")
      const made = setup.translator(language)
      translators.set(language, made)
      return made
    },
    close: () => vite.close(),
  }
}
