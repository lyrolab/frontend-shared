import type { SetupServer } from "msw/node"

import { createContract } from "../screens/contract.js"
import { findDescription } from "./description.js"

export interface CheckAnswersOptions {
  /** The API's descriptions. Default: `openapi.json` in the back-end package. */
  contract?: string | string[]
  /** What comes before the paths of the description, with the origin or without. Default: `/api`. */
  prefix?: string
}

/**
 * Checks every answer of MSW against the API's description. Returns what to do after each test,
 * which throws on an answer the API never gives: `afterEach(checkAnswers(server))`.
 */
export const checkAnswers = (
  server: Pick<SetupServer, "events">,
  {
    contract = findDescription(process.cwd()),
    prefix = "/api",
  }: CheckAnswersOptions = {},
): (() => Promise<void>) => {
  const check = createContract(contract)
  let requests = new Set<string>()
  let answers: Promise<string[]>[] = []

  server.events.on("request:start", ({ requestId }) => requests.add(requestId))
  server.events.on("response:mocked", ({ requestId, request, response }) => {
    // An answer that comes after its test is not the next one's.
    if (!requests.has(requestId)) return
    // A network failure is not an answer.
    if (response.type === "error") return
    const { method } = request
    const { status } = response
    const { origin, pathname } = new URL(request.url)
    const address = prefix.includes("://") ? origin + pathname : pathname
    if (!address.startsWith(`${prefix}/`)) return
    answers.push(
      response
        .clone()
        .arrayBuffer()
        .then((body) =>
          check({
            method,
            path: address.slice(prefix.length),
            status,
            type: response.headers.get("Content-Type"),
            body: Buffer.from(body),
          }).map((mismatch) => `${method} ${pathname}, ${status}: ${mismatch}`),
        ),
    )
  })

  return async () => {
    const given = answers
    answers = []
    requests = new Set()
    const mismatches = new Set((await Promise.all(given)).flat())
    if (mismatches.size > 0)
      throw new Error(
        `Mocked answers the API never gives:\n${[...mismatches].map((mismatch) => `- ${mismatch}`).join("\n")}`,
      )
  }
}
