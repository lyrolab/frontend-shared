import type { RequestHandler } from "msw"
import type { ActContext, Expected, Translator } from "./types.js"

/** One screen in one state. */
export interface Scenario<
  Language extends string = string,
  ViewportName extends string = string,
  ThemeName extends string = string,
> {
  /**
   * Serves the scenario's data, before the page opens. It may call the specs' own helpers,
   * those that render the app included: they serve their data, say which page they open and
   * stop there.
   */
  open?: (context: { language: Language }) => unknown
  /** The page to open, when no helper says it. */
  path?: string
  /** Brings the page to its state once it has loaded: opens a sheet, types, goes offline. */
  act?: (context: ActContext) => Promise<void>
  /** `loading` keeps a placeholder on screen, `error` an error; `content` refuses both. */
  expects?: Expected
  /** The browser's clock, when the data is from another day than the configured one. */
  now?: string
  /** `false` for the pages a visitor sees. */
  signedIn?: boolean
  storage?: Record<string, string>
  /** The default language only, unless the screen is worth checking in others. */
  languages?: readonly Language[]
  /** Every one unless the state exists on some only. */
  viewports?: readonly ViewportName[]
  /** The default theme only, unless the screen is worth checking in others. */
  themes?: readonly ThemeName[]
}

export interface Section<
  Language extends string = string,
  ViewportName extends string = string,
  ThemeName extends string = string,
> {
  name: string
  scenarios: Record<string, Scenario<Language, ViewportName, ThemeName>>
}

/** Declares a section for the app's own languages, viewports and themes, so all are checked. */
export const sectionsOf =
  <
    Language extends string,
    ViewportName extends string,
    ThemeName extends string = string,
  >() =>
  (
    name: string,
    scenarios: Record<string, Scenario<Language, ViewportName, ThemeName>>,
  ): Section<Language, ViewportName, ThemeName> => ({ name, scenarios })

/** What the specs' `setupServer()` returns, as far as scenarios need it. */
export interface MockServer {
  use: (...handlers: RequestHandler[]) => void
  resetHandlers: (...handlers: RequestHandler[]) => void
}

/** What `screens/setup.ts` exports by default: the app's own test server and translations. */
export interface ScreensSetup<Language extends string = string> {
  server: MockServer
  /** Answers every scenario starts from, on top of the server's own. */
  defaults?: (context: { language: Language }) => RequestHandler[]
  /** Must refuse a key without a label: a scenario would look for a control that has no such name. */
  translator?: (language: Language) => Translator
}

export const defineSetup = <Language extends string>(
  setup: ScreensSetup<Language>,
): ScreensSetup<Language> => setup
