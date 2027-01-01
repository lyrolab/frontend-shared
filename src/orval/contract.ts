import { createContract } from "../screens/contract.js"
import { findDescription } from "./description.js"

interface Server {
  events: {
    on(
      event: "response:mocked",
      listener: (event: { request: Request; response: Response }) => void,
    ): unknown
  }
}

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
  server: Server,
  {
    contract = findDescription(process.cwd()),
    prefix = "/api",
  }: CheckAnswersOptions = {},
): (() => Promise<void>) => {
  const check = createContract(contract)
  let answers: Promise<string[]>[] = []

  server.events.on("response:mocked", ({ request, response }) => {
    // A network failure is not an answer.
    if (response.type === "error") return
    const { origin, pathname } = new URL(request.url)
    const address = prefix.includes("://") ? origin + pathname : pathname
    if (!address.startsWith(`${prefix}/`)) return
    answers.push(
      response
        .clone()
        .arrayBuffer()
        .then((body) =>
          check({
            method: request.method,
            path: address.slice(prefix.length),
            status: response.status,
            type: response.headers.get("Content-Type"),
            body: Buffer.from(body),
          }),
        ),
    )
  })

  return async () => {
    const given = answers
    answers = []
    const mismatches = new Set((await Promise.all(given)).flat())
    if (mismatches.size > 0)
      throw new Error(
        `Mocked answers the API never gives:\n${[...mismatches].map((mismatch) => `- ${mismatch}`).join("\n")}`,
      )
  }
}
