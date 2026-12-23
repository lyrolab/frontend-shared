import type { Page } from "@playwright/test"
import { getResponse } from "msw"
import type { Contract } from "./contract.js"
import type { Problem, Shot } from "./types.js"

interface Options {
  origin: string
  prefix: string
  contract: Contract | null
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Answers the page's API calls from the shot's MSW handlers, in this process, and lets no other call out. */
export const mockApi = async (
  page: Page,
  shot: Shot,
  { origin, prefix, contract }: Options,
) => {
  const problems = new Map<string, Problem>()
  const report = (kind: Problem["kind"], detail: string) =>
    problems.set(`${kind} ${detail}`, { kind, detail })
  const traffic = { pending: 0, lastChange: performance.now(), offline: false }

  const checkBody = (
    method: string,
    path: string,
    status: number,
    body: Buffer,
  ) => {
    try {
      const value: unknown = JSON.parse(body.toString("utf8"))
      for (const detail of contract?.(method, path, status, value) ?? [])
        report("wrong-mock", detail)
    } catch (error) {
      report("wrong-mock", `${method} ${path}: ${String(error)}`)
    }
  }

  // Patterns rather than functions: Playwright then sends only these requests to this process.
  await page.route(
    new RegExp(`^https?://(?!${escaped(new URL(origin).host)}/)`),
    (route) => {
      const { host, pathname } = new URL(route.request().url())
      report("outside-call", `${route.request().method()} ${host}${pathname}`)
      return route.abort()
    },
  )
  // A socket opens and stays silent. One that is refused makes the app retry without end.
  await page.routeWebSocket(/^wss?:/, () => {})
  await page.route(`${origin}${prefix}/**`, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice(prefix.length)
    if (traffic.offline) return route.abort("internetdisconnected")
    traffic.pending += 1
    traffic.lastChange = performance.now()
    try {
      const response = await getResponse(
        shot.handlers,
        new Request(request.url(), {
          method: request.method(),
          headers: request.headers(),
          body: request.postDataBuffer() as BodyInit | null,
        }),
        { baseUrl: origin },
      )
      if (!response) {
        report("unmocked-call", `${request.method()} ${path}`)
        await route.fulfill({ status: 501, json: {} })
        return
      }
      if (response.type === "error") {
        await route.abort("failed")
        return
      }
      const body = Buffer.from(await response.arrayBuffer())
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body,
      })
      if (response.headers.get("content-type")?.includes("application/json"))
        checkBody(request.method(), path, response.status, body)
    } catch (error) {
      // The page closed while a call was on its way.
      if (!page.isClosed()) report("scenario-failed", String(error))
    } finally {
      traffic.pending -= 1
      traffic.lastChange = performance.now()
    }
  })
  page.on("response", (response) => {
    const { origin: from, pathname } = new URL(response.url())
    if (
      from === origin &&
      response.status() === 404 &&
      !pathname.startsWith(`${prefix}/`)
    )
      report("missing-file", pathname)
  })
  return { problems, traffic }
}

export type Traffic = Awaited<ReturnType<typeof mockApi>>["traffic"]
