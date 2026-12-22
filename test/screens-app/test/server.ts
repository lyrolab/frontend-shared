import { http, HttpResponse } from "msw"
import { setupServer } from "msw/node"
import { afterAll, beforeAll } from "vitest"
import { renderApp } from "./renderApp"

export const server = setupServer(
  http.get("*/api/notes", () => HttpResponse.json([])),
)
beforeAll(() => server.listen())
afterAll(() => server.close())

export const openNotes = async (titles: string[]) => {
  server.use(
    http.get("*/api/notes", () =>
      HttpResponse.json(titles.map((title) => ({ title }))),
    ),
  )
  await renderApp({ path: "/notes" })
  throw new Error("A scenario went past the page it opens")
}
