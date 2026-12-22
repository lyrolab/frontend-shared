import type { RequestHandler } from "msw"
import type { MockServer } from "../scenario.js"

/** Stands in for `msw/node`: it keeps the handlers for the browser instead of patching this process. */
export const setupServer = (
  ...initial: RequestHandler[]
): MockServer & Record<string, unknown> => {
  let handlers = initial
  return {
    use: (...added: RequestHandler[]) => {
      handlers = [...added, ...handlers]
    },
    resetHandlers: (...next: RequestHandler[]) => {
      handlers = next.length ? next : initial
    },
    listHandlers: () => handlers,
    listen: () => {},
    close: () => {},
    events: {
      on: () => {},
      removeListener: () => {},
      removeAllListeners: () => {},
    },
  }
}
