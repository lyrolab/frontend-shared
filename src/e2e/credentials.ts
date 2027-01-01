import { parseEnv } from "node:util"

const MASK = "***"

let secrets: string[] = []

/**
 * Gives the run what `E2E_ENV` holds, a `.env` file in one variable, and keeps its values out of
 * GitHub's log. Returns the names of the variables.
 */
export const takeCredentials = (): string[] => {
  const given = parseEnv(process.env.E2E_ENV ?? "") as Record<string, string>
  delete process.env.E2E_ENV
  // GitHub hides what it finds in one line.
  secrets = Object.values(given)
    .flatMap((value) => value.split(/\r?\n/))
    .filter((line) => line.trim())
    .toSorted((a, b) => b.length - a.length)
  if (process.env.GITHUB_ACTIONS)
    for (const secret of secrets)
      process.stdout.write(`::add-mask::${secret.replaceAll("%", "%25")}\n`)
  Object.assign(process.env, given)
  return Object.keys(given)
}

/** Takes those values out of a text of the report, which other jobs write without GitHub's masks. */
export const hideCredentials = (text: string) =>
  secrets.reduce((hidden, secret) => hidden.replaceAll(secret, MASK), text)
