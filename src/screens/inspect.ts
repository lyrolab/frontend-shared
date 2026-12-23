import type { Page } from "@playwright/test"
import type { Expected } from "./types.js"
import type { Traffic } from "./mockApi.js"

const POLL = 60
const QUIET = 150
const GIVE_UP_AFTER = 20_000
const TIMERS_AT_MOST = 10_000
// As long as the timers a page waits for: a loader that shows late has shown by then.
const LATEST_LOADER = 4500

// A progress bar without a value is a spinner; one in a button belongs to the button.
const SPINNER = '[role="progressbar"]:not([aria-valuenow]):not(button *)'
// One in a toast shows the time the toast has left.
const TOAST = ':is([role="status"], [role="alert"])'
const TOAST_BAR = `${TOAST} [role="progressbar"]:not([aria-valuenow])`

const DIALOGS = '[role="dialog"], [role="alertdialog"], dialog[open]'
// A menu that is always there shows its links, with nothing to open.
const OTHER_OVERLAYS =
  '[role="menu"], [role="listbox"], [popover]:popover-open, nav a[href]'

/** The names of components that open on top of a page. */
export const OVERLAY = /(Sheet|Dialog|Modal|Drawer|Menu|Popover)$/

/**
 * Counts the short timers a page waits for: a debounce, a transition, a retry. Longer ones
 * take something away later, such as a toast, and the screen is the one they have not ended.
 */
export const countTimers = () => {
  const LONGEST = 4500
  // A clock or a poll arms its next timer from its last; nothing on the page waits for its end.
  const DEEPEST = 5
  const waiting = new Set<number>()
  const { setTimeout: start, clearTimeout: stop } = window
  const readClock = Date.now
  let depth = 0
  let ahead = 0
  // The clock stands still, and a debounce that compares times would wait forever: while a
  // timer runs, its own delay has gone by.
  Date.now = () => readClock.call(Date) + ahead
  window.setTimeout = ((run: TimerHandler, delay = 0, ...values: unknown[]) => {
    const level = depth + 1
    const id = start(() => {
      waiting.delete(id)
      if (typeof run !== "function") return
      depth = level
      ahead = Number(delay) || 0
      try {
        run(...values)
      } catch (error) {
        // Playwright's clock logs what a timer throws; the page would crash on it.
        queueMicrotask(() => {
          throw error
        })
      } finally {
        depth = 0
        ahead = 0
      }
    }, delay)
    if (delay <= LONGEST && level <= DEEPEST) waiting.add(id)
    return id
  }) as typeof window.setTimeout
  window.clearTimeout = (id) => {
    waiting.delete(Number(id))
    stop(id)
  }
  Object.assign(window, { screensTimers: waiting })
}

/** The same numbers from one run to the next, for a page that draws from them. */
export const seedRandom = () => {
  let state = 1
  Math.random = () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
}

type Shows = (element: Element) => boolean

/** Tells what is on screen from what is only mounted: closed, transparent or slid away. */
export const tellShown = () => {
  const drawn = (element: Element) => {
    const { top, bottom, left, right } = element.getBoundingClientRect()
    return (
      right > Math.max(left, 0) &&
      bottom > Math.max(top, 0) &&
      left < innerWidth &&
      top < innerHeight &&
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
  }
  // A dialog's own box may be empty, around a panel placed on the screen.
  const shows: Shows = (element) =>
    drawn(element) || [...element.querySelectorAll("*")].some(drawn)
  Object.assign(window, { screensShows: shows })
}

const readPage = ({ loaders, bars }: { loaders: string; bars: string }) => {
  const onScreen = (element: Element) => {
    const { top, bottom } = element.getBoundingClientRect()
    return bottom >= 0 && top <= innerHeight
  }
  // A toast may close when its bar ends, and a screenshot ends every animation: held at its start.
  for (const animation of document.getAnimations()) {
    const { effect } = animation
    if (
      effect instanceof KeyframeEffect &&
      effect.target?.closest(bars) &&
      Number.isFinite(effect.getComputedTiming().endTime)
    ) {
      animation.playbackRate = 0
      animation.currentTime = 0
    }
  }
  // A lazy image a carousel keeps out of sight would never load.
  for (const image of document.images)
    if (!image.complete && onScreen(image)) image.loading = "eager"
  const loading = [...document.querySelectorAll(loaders)]
  return {
    html: document.body.innerHTML.length,
    text: document.body.innerText.trim().length,
    scroll: scrollY,
    busy: loading.length > 0,
    loader: loading.some((element) =>
      [element, ...element.querySelectorAll("*")].some((part) =>
        part.checkVisibility({ checkVisibilityCSS: true }),
      ),
    ),
    images: [...document.images].every(
      (image) =>
        image.complete || (image.loading === "lazy" && !onScreen(image)),
    ),
    fonts: document.fonts.status === "loaded",
    timers:
      (window as unknown as { screensTimers?: Set<number> }).screensTimers
        ?.size ?? 0,
  }
}

export type Settled = "settled" | "still-busy" | "never"

/**
 * Waits until the page shows its final state: no call on its way, nothing loading, nothing
 * moving. `still-busy` is a page that keeps starting timers and shows no other sign of change.
 */
export const settle = async (
  page: Page,
  traffic: Traffic,
  expects: Expected,
  loadingSelector?: string,
): Promise<Settled> => {
  const start = performance.now()
  const spinner = expects === "loading" ? SPINNER : `${SPINNER}:not(${TOAST} *)`
  const selectors = {
    loaders: ['[aria-busy="true"]', spinner, loadingSelector ?? []]
      .flat()
      .join(", "),
    bars: TOAST_BAR,
  }
  let before = ""
  while (performance.now() - start < GIVE_UP_AFTER) {
    const { timers, ...now } = await page.evaluate(readPage, selectors)
    const quiet = performance.now() - traffic.lastChange > QUIET
    const reached =
      expects === "loading"
        ? now.loader || (now.busy && performance.now() - start > LATEST_LOADER)
        : traffic.pending === 0 && !now.busy && now.text > 0 && now.images
    const state = JSON.stringify(now)
    if (reached && quiet && now.fonts && state === before) {
      if (expects === "loading" || timers === 0) return "settled"
      if (performance.now() - start > TIMERS_AT_MOST) return "still-busy"
    }
    before = state
    await page.waitForTimeout(POLL)
  }
  return "never"
}

type Fiber = {
  tag: number
  stateNode: unknown
  type: unknown
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
}

/**
 * Reads which React components are on the page, which own a dialog that is open, and which of
 * those named after an overlay own one: a menu, or what a portal shows elsewhere on the page.
 */
export const readComponents = (page: Page) =>
  page.evaluate(
    ({ dialogs, others, overlay }) => {
      const PORTAL = 4
      const shows = (window as unknown as { screensShows: Shows }).screensShows
      type Named = {
        name?: string
        displayName?: string
        render?: Named
        type?: Named
      }
      const nameOf = (type: unknown): string => {
        const named = type as Named | null
        if (named === null || typeof named === "string") return ""
        const inner = named.render ?? named.type
        return (
          named.name ??
          named.displayName ??
          (inner ? nameOf(inner) : "")
        ).replace(/\$\d+$/, "")
      }
      const fiberOf = (element: Element, prefix: string) => {
        const key = Object.keys(element).find((name) => name.startsWith(prefix))
        return key
          ? ((element as unknown as Record<string, Fiber>)[key] ?? null)
          : null
      }
      const mounted = new Set<string>()
      const owners = new Set<string>()
      const addOwners = (from: Fiber | null, named: RegExp) => {
        for (let fiber = from; fiber; fiber = fiber.return) {
          const name = nameOf(fiber.type)
          if (named.test(name)) owners.add(name)
        }
      }
      const showsPart = (fiber: Fiber | null): boolean => {
        for (let part = fiber; part; part = part.sibling)
          if (
            part.stateNode instanceof Element
              ? shows(part.stateNode)
              : part.tag !== PORTAL && showsPart(part.child)
          )
            return true
        return false
      }
      const container = [...document.querySelectorAll("*")]
        .map((element) => fiberOf(element, "__reactContainer$"))
        .find((fiber) => fiber !== null)
      // The container keeps the first of React's two trees; its root says which one is on screen.
      const current = (container?.stateNode as { current: Fiber } | undefined)
        ?.current
      const stack: (Fiber | null)[] = current ? [current] : []
      while (stack.length) {
        const fiber = stack.pop()
        if (!fiber) continue
        mounted.add(nameOf(fiber.type))
        if (fiber.tag === PORTAL && showsPart(fiber.child))
          addOwners(fiber, overlay)
        stack.push(fiber.sibling, fiber.child)
      }
      for (const [selector, named] of [
        [dialogs, /./],
        [others, overlay],
      ] as const)
        for (const element of document.querySelectorAll(selector))
          if (shows(element))
            addOwners(fiberOf(element, "__reactFiber$"), named)
      const named = (names: Set<string>) =>
        [...names].filter((name) => /^[A-Z]/.test(name)).toSorted()
      return { mounted: named(mounted), dialogs: named(owners) }
    },
    { dialogs: DIALOGS, others: OTHER_OVERLAYS, overlay: OVERLAY },
  )

/** How far the tallest scrolling area goes past what the viewport shows: an open sheet's own, else the page's. */
export const hiddenHeight = (page: Page) =>
  page.evaluate((dialogs) => {
    const { screensShows } = window as unknown as { screensShows: Shows }
    const sheet = [...document.querySelectorAll(dialogs)]
      .filter(screensShows)
      .at(-1)
    const elements = sheet
      ? [sheet, ...sheet.querySelectorAll("*")]
      : [...document.querySelectorAll("*")]
    const scrolls = elements.filter((element) => {
      if (element === document.documentElement) return true
      const { overflowY } = getComputedStyle(element)
      return overflowY === "auto" || overflowY === "scroll"
    })
    return Math.max(
      0,
      ...scrolls.map(
        ({ scrollHeight, clientHeight }) => scrollHeight - clientHeight,
      ),
    )
  }, DIALOGS)

export const scrollsSideways = (page: Page) =>
  page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement
    return scrollWidth > clientWidth ? scrollWidth - clientWidth : 0
  })
