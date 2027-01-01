import { messageOf } from "./http.js"

const MASK = "***"

/** A cookie such as `lang=en` is no secret, and hiding its value would hide words of the error. */
const SHORTEST_SECRET = 8

const secrets = new Set<string>()

/** Keeps these out of every error this package shows, from now on. */
export const hideFromErrors = (...values: (string | undefined)[]) => {
  for (const value of values)
    if (value && value.length >= SHORTEST_SECRET) secrets.add(value)
}

/** The first line alone: Playwright gives the headers of a request, tokens included, in the next ones. */
const describeSafely = (error: unknown) => {
  let text =
    messageOf(error)
      .trim()
      .split(/\r?\n|\r/, 1)[0] ?? ""
  for (const secret of [...secrets].toSorted((a, b) => b.length - a.length))
    text = text.replaceAll(secret, MASK)
  return text
    .replace(/\b((?:proxy-)?authorization|(?:set-)?cookie)\b.*/i, `$1: ${MASK}`)
    .replace(/\bBearer\b.*/i, `Bearer ${MASK}`)
    .replace(/\beyJ[\w-]+(\.[\w-]*)*/g, MASK)
}

/**
 * Runs a function of `e2e/session.ts`. What it throws can quote the headers it sent, and a token
 * with them, so only its first line is shown, masked. The whole error is the `cause`.
 */
export const runHook = async <Result>(
  what: string,
  hook: () => Result,
): Promise<Awaited<Result>> => {
  try {
    return await hook()
  } catch (cause) {
    throw new Error(`${what} failed: ${describeSafely(cause)}`, { cause })
  }
}
