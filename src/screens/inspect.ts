import type { Page } from "@playwright/test"
import type { Expected } from "./types.js"
import type { Traffic } from "./mockApi.js"

const POLL = 60
const QUIET = 150
const GIVE_UP_AFTER = 20_000
const TIMERS_AT_MOST = 10_000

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

const readPage = () => {
  const onScreen = (element: Element) => {
    const { top, bottom } = element.getBoundingClientRect()
    return bottom >= 0 && top <= innerHeight
  }
  return {
    html: document.body.innerHTML.length,
    text: document.body.innerText.trim().length,
    // A progress bar without a value is a spinner; one in a button belongs to the button.
    busy:
      document.querySelector(
        '[aria-busy="true"], [role="progressbar"]:not([aria-valuenow]):not(button *)',
      ) !== null,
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
): Promise<Settled> => {
  const start = performance.now()
  let before = ""
  while (performance.now() - start < GIVE_UP_AFTER) {
    const { timers, ...now } = await page.evaluate(readPage)
    const quiet = performance.now() - traffic.lastChange > QUIET
    const reached =
      expects === "loading"
        ? now.busy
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
  stateNode: unknown
  type: unknown
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
}

/** Reads which React components are on the page, and which own a dialog that is open. */
export const readComponents = (page: Page) =>
  page.evaluate(() => {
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
      stack.push(fiber.sibling, fiber.child)
    }
    const owners = new Set<string>()
    for (const dialog of document.querySelectorAll('[role="dialog"]'))
      for (
        let fiber = fiberOf(dialog, "__reactFiber$");
        fiber;
        fiber = fiber.return
      )
        owners.add(nameOf(fiber.type))
    const named = (names: Set<string>) =>
      [...names].filter((name) => /^[A-Z]/.test(name)).toSorted()
    return { mounted: named(mounted), dialogs: named(owners) }
  })

/** How far the tallest scrolling area goes past what the viewport shows: an open sheet's own, else the page's. */
export const hiddenHeight = (page: Page) =>
  page.evaluate(() => {
    const sheet = [...document.querySelectorAll('[role="dialog"]')].at(-1)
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
  })

export const scrollsSideways = (page: Page) =>
  page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement
    return scrollWidth > clientWidth ? scrollWidth - clientWidth : 0
  })
