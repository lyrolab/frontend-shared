import type { HttpHandler, HttpResponseResolver } from "msw"

type ResolverInfo = Parameters<HttpResponseResolver>[0]

/** Whether a body is the standard one of a refusal, "problem details" (RFC 9457). */
const isProblem = (body: unknown) =>
  typeof body === "object" &&
  body !== null &&
  "title" in body &&
  "status" in body &&
  typeof body.status === "number"

/** Answers from within a handler, whatever else it was to return. */
export type Answering = () => never

/**
 * An answer with another status than the usual one, for a refusal above all:
 * `getNotesControllerFindMockHandler(respond(404, problem({ status: 404 })))`.
 * From within a handler's function, call what it returns: `return respond(409)()`.
 */
export function respond(
  status: number,
  body?: unknown,
  init?: { headers?: Record<string, string> },
): Answering
/** An answer that a helper of the project makes. */
export function respond(response: Response): Answering
export function respond(
  answer: number | Response,
  body?: unknown,
  { headers }: { headers?: Record<string, string> } = {},
): Answering {
  // MSW answers with a response that a handler throws.
  return () => {
    if (typeof answer !== "number") throw answer.clone()
    const sent = new Headers(headers)
    if (body !== undefined && !sent.has("Content-Type"))
      sent.set(
        "Content-Type",
        `application/${isProblem(body) ? "problem+json" : "json"}`,
      )
    throw new Response(body === undefined ? null : JSON.stringify(body), {
      status: answer,
      headers: sent,
    })
  }
}

/** A handler's function that makes its whole answer, with a helper of the project. */
export const respondWith =
  <Info extends ResolverInfo>(
    make: (info: Info) => Response | Promise<Response>,
  ) =>
  async (info: Info): Promise<never> => {
    throw await make(info)
  }

/** The network fails before any answer. */
export const networkFailure: Answering = () => {
  throw Response.error()
}

/** The usual answer of an operation that has no body. */
export const nothing = (): void => {}

/** Limits a handler to the calls whose address has these parameters; others go to the next handler. */
export const withParams = <Handler extends HttpHandler>(
  params: Record<string, string>,
  handler: Handler,
): Handler => {
  const { path } = handler.info
  for (const name of Object.keys(params))
    if (!`${String(path)}/`.includes(`/:${name}/`))
      throw new Error(`${String(path)} has no :${name}`)
  const matches = handler.predicate.bind(handler)
  handler.predicate = async (args) =>
    (await matches(args)) &&
    Object.entries(params).every(
      ([name, value]) => args.parsedResult.match.params?.[name] === value,
    )
  return handler
}
