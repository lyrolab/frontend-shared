import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { InlineConfig } from "vite"
import { featuresWith, findFeatures } from "../e2e/features.js"
import { DEFAULT_TOLERANCE, type Tolerance } from "./pixels.js"
import type { Theme, Viewport } from "./types.js"

/** The app to run: a folder of built files, or a server of its own. */
export type App =
  | { dist: string; entry?: string }
  | { origin: string; close: () => void | Promise<void> }

/** What `screens/screens.config.ts` says about an app. Paths are relative to its package. */
export interface ScreensOptions {
  /** The clock every screen shows, unless its scenario moves it: an ISO instant. */
  now: string
  timeZone: string
  /** Each language's browser locale. The first one is the default. */
  languages: Record<string, { locale: string }>
  viewports?: Record<string, Viewport>
  /** The app's themes, `light` alone by default. The first one is the default. */
  themes?: Record<string, Theme>
  api: {
    /** The path the app calls its API under. */
    prefix: string
    /** The OpenAPI document its mocks must match, or one for each back end. */
    contract?: string | string[]
    /**
     * What an answer that does not match it does: `fail` the run, or only `report` it. An app with
     * an `e2e/features` folder fails by default, and any other reports.
     */
    mismatch?: "fail" | "report"
  }
  /** The storage that signs someone in at `now`; see `oidcSession`. */
  session?: (now: string) => Record<string, string>
  /** Where the app keeps that session: the tab's session storage by default. */
  sessionStore?: "session" | "local"
  /** What the app reads from `window` as it starts, such as its runtime configuration. */
  globals?: Record<string, unknown>
  /** The app's routes, `$param` style, for coverage. TanStack Router's generated tree by default. */
  routes?: () => string[]
  /** The component files coverage looks for. */
  components?: string[]
  /** The component, or components, that show an error in place of content. */
  errorComponent?: string | string[]
  /** What else on the page means it is loading, as a CSS selector: `.MuiSkeleton-root`. */
  loadingSelector?: string
  /** What `--compare`, and a picture taken again, take for the browser's own noise: `{ levels: 4, pixels: 100 }` by default. */
  tolerance?: Partial<Tolerance>
  /** Modules of the specs' helpers to replace, as written in the import. */
  standIns?: Record<string, string>
  /** Vite options the scenarios need to load. */
  vite?: InlineConfig
  /** Builds or starts the app, in place of a one-file Vite build. */
  app?: (context: { root: string; dist: string }) => Promise<App>
  /** The address the app believes it is served from. */
  origin?: string
}

const DEFAULTS = {
  viewports: {
    phone: { width: 390, height: 844, touch: true, scale: 2 },
    desktop: { width: 1440, height: 900 },
  } as Record<string, Viewport>,
  themes: { light: { colorScheme: "light" } } as Record<string, Theme>,
  components: [
    "src/modules/*/pages/**/*.tsx",
    "src/modules/*/components/**/*.tsx",
  ],
  // Browsers trust `localhost` names like HTTPS ones, and a fixed one keeps links the same between runs.
  origin: "http://app.localhost",
}

export const defineScreens = (options: ScreensOptions): ScreensOptions =>
  options

export const resolveConfig = (root: string, options: ScreensOptions) => {
  const folder = findFeatures(root)
  const features = {
    folder,
    names: featuresWith(folder, "screens.ts"),
  }
  const mismatch =
    options.api.mismatch ?? (features.names.length > 0 ? "fail" : "report")
  return {
    ...DEFAULTS,
    routes: () => tanstackRoutes(root),
    ...options,
    api: { ...options.api, mismatch },
    tolerance: { ...DEFAULT_TOLERANCE, ...options.tolerance },
    root,
    features,
  }
}

export type ScreensConfig = ReturnType<typeof resolveConfig>

/** The routes in the tree TanStack Router generates, none when there is no such file. */
export const tanstackRoutes = (
  root: string,
  file = "src/routeTree.gen.ts",
): string[] => {
  const tree = join(root, file)
  if (!existsSync(tree)) return []
  const block = /interface FileRoutesByTo \{([^}]*)\}/.exec(
    readFileSync(tree, "utf8"),
  )
  return [...(block?.[1] ?? "").matchAll(/'([^']+)':/g)].flatMap(
    ([, route]) => route ?? [],
  )
}

const DAY = 86_400

/** The session `oidc-client-ts` keeps for someone who signed in, good for a day. */
export const oidcSession =
  ({
    authority,
    clientId,
    profile = { sub: "user" },
  }: {
    authority: string
    clientId: string
    profile?: Record<string, unknown>
  }) =>
  (now: string): Record<string, string> => ({
    [`oidc.user:${authority}:${clientId}`]: JSON.stringify({
      access_token: "access-token",
      token_type: "Bearer",
      scope: "openid",
      profile: { iss: authority, aud: clientId, exp: 0, iat: 0, ...profile },
      expires_at: Math.floor(Date.parse(now) / 1000) + DAY,
    }),
  })
