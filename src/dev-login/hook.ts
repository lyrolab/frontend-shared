import { DevLoginError } from "./http.js"

/** Playwright's word for an answer `failOnStatusCode` refuses. */
const REFUSED_BY_PLAYWRIGHT = /^\w+\.\w+: (\d{3}) /

const statusIn = (error: object): number | undefined => {
  const { status, statusCode, response, message } = error as {
    status?: unknown
    statusCode?: unknown
    response?: { status?: unknown }
    message?: unknown
  }
  const told = REFUSED_BY_PLAYWRIGHT.exec(String(message))?.[1]
  return [status, statusCode, response?.status, told && Number(told)].find(
    (code): code is number => Number.isInteger(code),
  )
}

/** Any other text can quote what the function sent or received, and a token with it. */
const describeSafely = (error: unknown) => {
  if (error instanceof DevLoginError) return error.safeMessage
  const given = Object(error) as object
  const status = statusIn(given)
  return `${given.constructor?.name ?? "Error"}${status ? ` (HTTP ${status})` : ""}`
}

/**
 * Runs a function of `e2e/session.ts`. Of what it throws, only what is safe to show goes on: not
 * even a `cause`, which whoever logs the error would write too.
 */
export const runHook = async <Result>(
  what: string,
  hook: () => Result,
): Promise<Awaited<Result>> => {
  try {
    return await hook()
  } catch (error) {
    throw new DevLoginError(`${what} failed: ${describeSafely(error)}`)
  }
}
