import type { Locator, Page } from "@playwright/test"
import type { RequestHandler } from "msw"

/** The size of a screen, and what else makes it a phone rather than a small window. */
export interface Viewport {
  width: number
  height: number
  /** A touch screen: no hover, a coarse pointer and a mobile layout viewport. */
  touch?: boolean
  /** Pixels drawn per CSS pixel. */
  scale?: number
}

/** A look the app offers: what the system asks for, and what the app stores to choose it. */
export interface Theme {
  colorScheme: "light" | "dark"
  storage?: Record<string, string>
}

export type Expected = "content" | "loading" | "error"

export type Role =
  | "button"
  | "link"
  | "menuitem"
  | "tab"
  | "radio"
  | "checkbox"
  | "switch"
  | "option"

export type Translator = (
  key: string,
  values?: Record<string, unknown>,
) => string

export interface ActContext {
  page: Page
  /** The app's own translator, so a renamed label never breaks a scenario silently. */
  t: Translator
  /** Presses the one control with exactly this name, a button unless `role` says otherwise. */
  tap: (name: string | RegExp, role?: Role) => Promise<void>
  /** Keeps a finger on it long enough to open what a long press opens. Touch viewports only. */
  hold: (target: Locator) => Promise<void>
  /** Whether the viewport is a touch device, for a control that only one of the two has. */
  touch: boolean
  language: string
  goOffline: () => Promise<void>
}

/** One screen in one state, ready to capture. */
export interface Shot {
  id: string
  /** The feature folder it comes from, if any. */
  feature?: string
  section: string
  scenario: string
  language: string
  viewport: string
  theme: string
  path: string
  signedIn: boolean
  now: string
  expects: Expected
  storage: Record<string, string>
  handlers: RequestHandler[]
  act?: (context: ActContext) => Promise<void>
}

export type ShotPlan = Pick<
  Shot,
  "id" | "feature" | "section" | "scenario" | "language" | "viewport" | "theme"
> & { prepare: () => Promise<Shot> }

export type ProblemKind =
  | "scenario-failed"
  | "crashed"
  | "caught-error"
  | "blank"
  | "not-settled"
  | "unexpected-error"
  | "missing-state"
  | "unmocked-call"
  | "wrong-mock"
  | "broken-contract"
  | "outside-call"
  | "missing-file"
  | "still-busy"
  | "unreadable"
  | "sideways-scroll"

/** What makes a picture unusable, as opposed to something worth a look in it. */
export const BROKEN: ReadonlySet<ProblemKind> = new Set([
  "scenario-failed",
  "crashed",
  "blank",
  "not-settled",
  "unexpected-error",
  "missing-state",
  "unmocked-call",
  "broken-contract",
])

export interface Problem {
  kind: ProblemKind
  detail: string
}

export interface Result {
  id: string
  feature?: string
  section: string
  scenario: string
  language: string
  viewport: string
  theme: string
  path: string
  /** What the viewport shows. */
  file: string | null
  /** The whole page or sheet, when it is taller than the viewport. */
  fullFile: string | null
  hash: string | null
  problems: Problem[]
  /** The words on screen, to check a state without opening its picture. */
  text: string
  components: string[]
  dialogs: string[]
  ms: number
}
