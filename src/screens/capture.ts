import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test"
import { createHash } from "node:crypto"
import { join } from "node:path"
import type { ScreensConfig } from "./config.js"
import type { Contract } from "./contract.js"
import {
  countTimers,
  hiddenHeight,
  readComponents,
  scrollsSideways,
  seedRandom,
  settle,
  tellShown,
} from "./inspect.js"
import { mockApi, type Traffic } from "./mockApi.js"
import { samePicture } from "./pixels.js"
import type {
  ActContext,
  Problem,
  Result,
  Shot,
  ShotPlan,
  Translator,
} from "./types.js"

const TALLEST = 8000
const TAKES_AT_MOST = 5
const BETWEEN_TAKES = 60

interface Options {
  config: ScreensConfig
  origin: string
  contract: Contract | null
  out: string
  translate: (language: string) => Translator
}

const shapeOf = ({
  viewport,
  language,
  theme,
}: Pick<Shot, "viewport" | "language" | "theme">) =>
  `${viewport} ${language} ${theme}`

type Pool = Map<string, BrowserContext>

const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error))
    // eslint-disable-next-line no-control-regex -- Playwright colours its messages
    .replace(/\u001B\[\d+m/g, "")
    .split("\n")
    .slice(0, 3)
    .join(" ")

const openPage = async (
  browser: Browser,
  pool: Pool,
  shot: Shot,
  { config, origin }: Options,
) => {
  // One context per worker and shape keeps the app's code compiled from one shot to the next.
  const key = shapeOf(shot)
  const { touch, scale, ...viewport } = config.viewports[shot.viewport] ?? {}
  const context =
    pool.get(key) ??
    (await browser.newContext({
      viewport: viewport as { width: number; height: number },
      hasTouch: touch,
      isMobile: touch,
      deviceScaleFactor: scale,
      locale: config.languages[shot.language]?.locale,
      timezoneId: config.timeZone,
      colorScheme: config.themes[shot.theme]?.colorScheme,
      reducedMotion: "reduce",
      serviceWorkers: "block",
    }))
  pool.set(key, context)
  const page = await context.newPage()
  const browserSession = await context.newCDPSession(page)
  await browserSession.send("Storage.clearDataForOrigin", {
    origin,
    storageTypes: "cookies,local_storage,indexeddb,cache_storage",
  })
  await browserSession.detach()
  await page.clock.setFixedTime(new Date(shot.now))
  for (const script of [countTimers, seedRandom, tellShown])
    await page.addInitScript(script)
  const signedIn = (shot.signedIn && config.session?.(shot.now)) || {}
  const inLocal = config.sessionStore === "local"
  await page.addInitScript(
    ({ session, local, globals }) => {
      if (location.origin === "null") return
      // A configuration file the page loads must not take these back.
      for (const [name, value] of Object.entries(globals))
        Object.defineProperty(window, name, { get: () => value, set: () => {} })
      for (const [name, value] of Object.entries(session))
        sessionStorage.setItem(name, value)
      for (const [name, value] of Object.entries(local))
        localStorage.setItem(name, value)
    },
    {
      session: inLocal ? {} : signedIn,
      local: { ...(inLocal ? signedIn : {}), ...shot.storage },
      globals: config.globals ?? {},
    },
  )
  return { context, page }
}

/**
 * Takes the picture again until two in a row are the same: the page's HTML does not say what a
 * style, an observer or an image still does. The last one is kept when they never are.
 */
const takeSteady = async (
  page: Page,
  path: string,
  { tolerance }: ScreensConfig,
) => {
  const take = () => page.screenshot({ path, animations: "disabled" })
  let image = await take()
  for (let takes = 1; takes < TAKES_AT_MOST; takes++) {
    const before = image
    image = await take()
    if (samePicture(before, image, tolerance)) return { image, steady: true }
    await page.waitForTimeout(BETWEEN_TAKES)
  }
  return { image, steady: false }
}

/** The whole page or sheet, when the viewport does not show all of it. */
const takeWhole = async (
  page: Page,
  path: string,
  { expects }: Shot,
  traffic: Traffic,
  config: ScreensConfig,
) => {
  const hidden = await hiddenHeight(page)
  const viewport = page.viewportSize()
  if (hidden < 8 || !viewport) return null
  await page.setViewportSize({
    ...viewport,
    height: Math.min(TALLEST, viewport.height + hidden),
  })
  await settle(page, traffic, expects, config.loadingSelector)
  const taken = await takeSteady(page, path, config)
  await page.setViewportSize(viewport)
  return taken
}

const problemsOf = async (
  page: Page,
  shot: Shot,
  { mounted, text }: { mounted: string[]; text: string },
  errorComponent: string | string[] = [],
) => {
  const problems: Problem[] = []
  const errors = [errorComponent].flat()
  const shown = errors.filter((name) => mounted.includes(name))
  const showsError = shown.length > 0
  if (showsError && shot.expects !== "error")
    problems.push({
      kind: "unexpected-error",
      detail: `shows ${shown.join(", ")}; set expects: "error" if it is the point`,
    })
  if (errors.length > 0 && !showsError && shot.expects === "error")
    problems.push({ kind: "missing-state", detail: "shows no error" })
  if (mounted.length === 0)
    problems.push({
      kind: "unreadable",
      detail: "no named React component, so errors and coverage go unseen",
    })
  if (text === "" && shot.expects !== "loading")
    problems.push({ kind: "blank", detail: "no text on the page" })
  const sideways = await scrollsSideways(page)
  if (sideways)
    problems.push({ kind: "sideways-scroll", detail: `${sideways} px` })
  return problems
}

/** React hands an error a boundary caught to the console, and the page shows on. */
const caught = (text: string, { expects }: Shot): Problem[] => {
  const [line = ""] = text.split("\n")
  if (/Failed to fetch|Failed to load resource/.test(line)) return []
  if (/^(Type|Reference|Range|Syntax)Error: /.test(line))
    return [{ kind: "crashed", detail: `behind an error boundary: ${line}` }]
  if (/^\w*Error: /.test(line) && expects !== "error")
    return [{ kind: "caught-error", detail: line }]
  return []
}

const TOGGLES = new Set<string | undefined>(["radio", "checkbox", "switch"])

const tapOn =
  (page: Page): ActContext["tap"] =>
  async (name, role = "button") => {
    const control = page.getByRole(role, { name, exact: true })
    // A styled toggle hides its input under what a finger presses.
    if (TOGGLES.has(role)) await control.dispatchEvent("click")
    else await control.click()
  }

const HOLD_MS = 700

const holdOn =
  (page: Page, touch: boolean, now: string): ActContext["hold"] =>
  async (target) => {
    if (!touch) throw new Error("hold needs a touch viewport")
    await target.scrollIntoViewIfNeeded()
    const box = await target.boundingBox()
    if (!box) throw new Error("hold found nothing on screen")
    const finger = await page.context().newCDPSession(page)
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await finger.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [point],
    })
    await page.waitForTimeout(HOLD_MS)
    // Nobody's long press ends in a click, which would close what it opened.
    await page.evaluate(() => {
      addEventListener("touchend", (event) => event.preventDefault(), {
        // Before the app, which may keep the event to itself.
        capture: true,
        once: true,
        passive: false,
      })
    })
    await finger.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    })
    await finger.detach()
    // The page's clock stands still, and a page may ignore taps right after the finger lifts.
    await page.clock.setFixedTime(new Date(Date.parse(now) + 1000))
  }

const captureShot = async (
  browser: Browser,
  pool: Pool,
  shot: Shot,
  options: Options,
): Promise<Omit<Result, "ms">> => {
  const { config, origin, contract, out, translate } = options
  const { loadingSelector } = config
  const touch = config.viewports[shot.viewport]?.touch ?? false
  const { context, page } = await openPage(browser, pool, shot, options)
  const found: Problem[] = []
  page.on("pageerror", (error) =>
    found.push({ kind: "crashed", detail: messageOf(error) }),
  )
  page.on("console", (message) => {
    if (message.type() === "error") found.push(...caught(message.text(), shot))
  })
  const { problems, traffic } = await mockApi(page, shot, {
    origin,
    prefix: config.api.prefix,
    contract,
    strict: config.api.mismatch === "fail",
  })
  const base = {
    id: shot.id,
    ...(shot.feature && { feature: shot.feature }),
    section: shot.section,
    scenario: shot.scenario,
    language: shot.language,
    viewport: shot.viewport,
    theme: shot.theme,
  }
  try {
    await page.goto(`${origin}${shot.path}`)
    if (shot.act) {
      await settle(page, traffic, "content", loadingSelector)
      page.setDefaultTimeout(8000)
      await shot
        .act({
          page,
          t: (key, values) => translate(shot.language)(key, values),
          tap: tapOn(page),
          hold: holdOn(page, touch, shot.now),
          touch,
          language: shot.language,
          goOffline: () => {
            traffic.offline = true
            return context.setOffline(true)
          },
        })
        .catch((error: unknown) =>
          found.push({ kind: "scenario-failed", detail: messageOf(error) }),
        )
    }
    const settled = await settle(page, traffic, shot.expects, loadingSelector)
    if (settled === "never")
      found.push({
        kind: "not-settled",
        detail: `${traffic.pending} calls on their way after 20 s`,
      })
    if (settled === "still-busy")
      found.push({ kind: "still-busy", detail: "timers never stop" })
    const file = `${shot.id}.png`
    const { image, steady } = await takeSteady(page, join(out, file), config)
    // Read once a screenshot has ended what was still opening or closing.
    const { mounted, dialogs } = await readComponents(page)
    const text = await page.evaluate(() => document.body.innerText.trim())
    found.push(
      ...(await problemsOf(
        page,
        shot,
        { mounted, text },
        config.errorComponent,
      )),
    )
    const path = new URL(page.url()).pathname
    const fullFile = `${shot.id}.full.png`
    const whole = await takeWhole(
      page,
      join(out, fullFile),
      shot,
      traffic,
      config,
    )
    if (!steady || whole?.steady === false)
      found.push({
        kind: "still-busy",
        detail: `the picture still changed after ${TAKES_AT_MOST} takes`,
      })
    const hash = createHash("sha256").update(image)
    if (whole) hash.update(whole.image)
    return {
      ...base,
      path,
      file,
      fullFile: whole && fullFile,
      hash: hash.digest("hex"),
      problems: [...problems.values(), ...found],
      text,
      components: mounted,
      dialogs,
    }
  } finally {
    await page.close()
    await context.setOffline(false)
  }
}

const captureOne = async (
  browser: Browser,
  pool: Pool,
  plan: ShotPlan,
  options: Options,
): Promise<Result> => {
  const start = performance.now()
  const { prepare: _, ...identity } = plan
  const result = await plan
    .prepare()
    .then((shot) => captureShot(browser, pool, shot, options))
    .catch((error: unknown): Omit<Result, "ms"> => ({
      ...identity,
      path: "",
      file: null,
      fullFile: null,
      hash: null,
      problems: [{ kind: "scenario-failed", detail: messageOf(error) }],
      text: "",
      components: [],
      dialogs: [],
    }))
  return { ...result, ms: Math.round(performance.now() - start) }
}

/** A browser that finds the app at `origin`, wherever it is served. */
export const launchBrowser = (origin: string, address: string | null) =>
  chromium.launch({
    args: [
      // A scroll the app starts from script would still be moving in the picture.
      "--disable-smooth-scrolling",
      ...(address
        ? [`--host-resolver-rules=MAP ${new URL(origin).host} ${address}`]
        : []),
    ],
  })

/** Captures every shot, `jobs` at a time, in the order they were planned. */
export const captureAll = async (
  browser: Browser,
  plans: ShotPlan[],
  jobs: number,
  options: Options,
) => {
  const results: Result[] = []
  const queue = [...plans.entries()]
  const work = async () => {
    const pool: Pool = new Map()
    // Staying on one shape keeps a worker's browser warm; it changes only once none is left.
    const take = () => {
      const same = queue.findIndex(([, plan]) => pool.has(shapeOf(plan)))
      return queue.splice(Math.max(same, 0), 1)[0]
    }
    for (let next = take(); next; next = take()) {
      const [index, plan] = next
      results[index] = await captureOne(browser, pool, plan, options)
    }
    await Promise.all([...pool.values()].map((context) => context.close()))
  }
  await Promise.all(Array.from({ length: jobs }, work))
  return results
}
