export interface Opened {
  path?: string
  signedIn?: boolean
}

// Vite may load its own copy of this module for the scenarios; both must see the same page.
const KEY = Symbol.for("@lyrolab/frontend-shared/screens/opened")
const shared = globalThis as { [KEY]?: Opened | null }

/**
 * Stands in for the specs' function that renders the app: it notes the page a helper opens
 * and never returns, so the helper stops where a spec would start to look.
 */
export const openInstead = (page: Opened = {}): Promise<never> => {
  shared[KEY] = page
  return new Promise<never>(() => {})
}

export const takeOpened = () => {
  const taken = shared[KEY] ?? null
  shared[KEY] = null
  return taken
}
