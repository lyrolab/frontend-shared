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
const TOAST = '[role="status"], [role="alert"]'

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

/** Tells what the page shows from what is only mounted: closed, transparent, folded or slid away. */
export const tellShown = () => {
  const meet = (one: DOMRect, other: DOMRect) => {
    const left = Math.max(one.left, other.left)
    const top = Math.max(one.top, other.top)
    return new DOMRect(
      left,
      top,
      Math.max(0, Math.min(one.right, other.right) - left),
      Math.max(0, Math.min(one.bottom, other.bottom) - top),
    )
  }
  const drawn = (element: Element) => {
    if (
      !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      return false
    let box = element.getBoundingClientRect()
    let part: Element | null = element
    // What the page scrolls to is on it; what is placed on the screen has nowhere else to be.
    let height = Infinity
    while (part && part !== document.body) {
      if (!box.width || !box.height) return false
      const { position } = getComputedStyle(part)
      if (position === "fixed") {
        height = innerHeight
        break
      }
      part =
        position === "absolute" && part instanceof HTMLElement
          ? part.offsetParent
          : part.parentElement
      if (!part || part === document.body) break
      const { overflowX, overflowY } = getComputedStyle(part)
      const around = part.getBoundingClientRect()
      if (/auto|scroll/.test(overflowX + overflowY)) box = around
      else if (overflowX !== "visible") box = meet(box, around)
    }
    const screen = new DOMRect(0, -scrollY, innerWidth, height + scrollY)
    const { width, height: rest } = meet(box, screen)
    return width > 0 && rest > 0
  }
  // A dialog's own box may be empty, around a panel placed on the screen.
  const shows: Shows = (element) =>
    drawn(element) || [...element.querySelectorAll("*")].some(drawn)
  Object.assign(window, { screensShows: shows })
}

interface Loaders {
  /** What always means the page is loading. */
  loaders: string
  spinner: string
  toast: string
  /** Whether a loader is what the picture is about. */
  wanted: boolean
}

const readPage = ({ loaders, spinner, toast, wanted }: Loaders) => {
  /** Whether nobody can see a loader, for sure. In doubt it counts: a picture must not come too early. */
  const isHidden = (loader: Element) => {
    const parts = [loader, ...loader.querySelectorAll("*")]
    const around: Element[] = []
    for (let part: Element | null = loader; part; part = part.parentElement)
      around.push(part)
    const styles = parts.flatMap((part) =>
      [null, "::before", "::after"].map((pseudo) =>
        getComputedStyle(part, pseudo),
      ),
    )
    const willChange = (element: Element, property: RegExp) =>
      element
        .getAnimations()
        .some(
          ({ playState, effect }) =>
            playState !== "finished" &&
            effect instanceof KeyframeEffect &&
            effect
              .getKeyframes()
              .some((frame) =>
                Object.keys(frame).some((name) => property.test(name)),
              ),
        )
    if (
      styles.every(({ visibility }) => visibility !== "visible") &&
      ![...around, ...parts].some((part) => willChange(part, /^visibility$/))
    )
      return true

    /** Whether an element folded to nothing holds the whole loader, which nothing positioned leaves. */
    const folds = (
      element: Element,
      { overflowX, overflowY }: CSSStyleDeclaration,
    ) => {
      const cuts = /hidden|auto|scroll/
      // What the body cuts, the window cuts in its place.
      if (!(element instanceof HTMLElement) || element.contains(document.body))
        return false
      const inside = around.slice(0, around.indexOf(element))
      return (
        ((cuts.test(overflowX) && element.clientWidth === 0) ||
          (cuts.test(overflowY) && element.clientHeight === 0)) &&
        !willChange(element, /width|height|size/i) &&
        [...styles, ...inside.map((part) => getComputedStyle(part))].every(
          ({ position }) => !/absolute|fixed/.test(position),
        )
      )
    }
    return around.some((element) => {
      const style = getComputedStyle(element)
      if (style.display === "none") return true
      // Neither its opacity nor its overflow applies.
      if (style.display === "contents") return false
      if (style.opacity === "0" && !willChange(element, /^opacity$/))
        return true
      return style.display !== "inline" && folds(element, style)
    })
  }
  const onScreen = (element: Element) => {
    const { top, bottom } = element.getBoundingClientRect()
    return bottom >= 0 && top <= innerHeight
  }
  // A spinner turns without end. A bar that runs out is the time a toast has left.
  const LONG = 1000
  const endOf = ({ effect }: Animation) =>
    Number(effect?.getComputedTiming().endTime ?? 0)
  const timeLeft = (bar: Element) => {
    const ends = bar.getAnimations({ subtree: true }).map(endOf)
    return (
      ends.every(Number.isFinite) &&
      (ends.some((end) => end >= LONG) || bar.closest(toast) !== null)
    )
  }
  const spinners = [...document.querySelectorAll(spinner)]
  // The toast may close with its bar, and a screenshot ends every animation: held at its start.
  for (const bar of spinners.filter(timeLeft))
    for (const animation of bar.getAnimations({ subtree: true }))
      if (endOf(animation) >= LONG) {
        animation.playbackRate = 0
        animation.currentTime = 0
      }
  // A lazy image a carousel keeps out of sight would never load.
  for (const image of document.images)
    if (!image.complete && onScreen(image)) image.loading = "eager"
  const loading = [
    ...document.querySelectorAll(loaders),
    ...spinners.filter((bar) => wanted || !timeLeft(bar)),
    // One that stays mounted out of sight has nothing left to load.
  ].filter((loader) => wanted || !isHidden(loader))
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
  const selectors = {
    loaders: ['[aria-busy="true"]', loadingSelector ?? []].flat().join(", "),
    spinner: SPINNER,
    toast: TOAST,
    wanted: expects === "loading",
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
      const fiberOf = (element: Node, prefix: string) => {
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
      // An app that renders the whole document has it as its container.
      const container = [document, ...document.querySelectorAll("*")]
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
