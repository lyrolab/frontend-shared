const nothing = () => {}

const events = { addEventListener: nothing, removeEventListener: nothing }

/** An element that takes what it is given and shows none of it. */
const createElement = (tagName = "div") => ({
  ...events,
  tagName: tagName.toUpperCase(),
  style: {},
  dataset: {},
  classList: { add: nothing, remove: nothing, toggle: nothing },
  childNodes: [],
  setAttribute: nothing,
  removeAttribute: nothing,
  getAttribute: () => null,
  append: nothing,
  appendChild: <T>(child: T) => child,
  insertBefore: <T>(child: T) => child,
  remove: nothing,
  querySelector: () => null,
  querySelectorAll: () => [],
})

/**
 * Stands in for the page the scenarios' modules expect as they load: enough to add a style, look
 * for an element that is not there or listen to something that never happens.
 */
export const standInWindow = ({
  globals,
  origin,
}: {
  globals?: Record<string, unknown>
  origin: string
}) => {
  const document = {
    ...events,
    title: "",
    cookie: "",
    documentElement: createElement("html"),
    head: createElement("head"),
    body: createElement("body"),
    createElement,
    createTextNode: () => ({}),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  const { navigator } = globalThis
  return {
    document,
    window: {
      ...events,
      navigator,
      matchMedia: () => ({ ...events, matches: false }),
      ...globals,
      document,
      location: new URL(origin),
    },
  }
}
