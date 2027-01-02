import { parseEnv } from "node:util"
import { escapeExpression } from "./command.js"

const MASK = "***"

let secrets: RegExp[] = []

const inHex = (codes: Iterable<number>, before: string, length: number) =>
  Array.from(
    codes,
    (code) => before + code.toString(16).padStart(length, "0"),
  ).join("")

/** Finds a value as it is, and as JSON, an address or a form writes it, even one inside another. */
const expressionOf = (value: string) =>
  new RegExp(
    Array.from(value, (character) => {
      const forms = [
        escapeExpression(character),
        escapeExpression(JSON.stringify(character).slice(1, -1)),
        inHex(Buffer.from(character), "%(?:25)*", 2),
        inHex(
          character.split("").map((unit) => unit.charCodeAt(0)),
          "\\\\*u",
          4,
        ),
        ...(character === " " ? ["\\+"] : []),
      ]
      return `\\\\*(?:${forms.join("|")})`
    }).join(""),
    "gi",
  )

/** GitHub hides what it finds in one line. */
const linesOf = (values: string[]) =>
  values
    .flatMap((value) => value.split(/\r?\n/))
    .map((line) => line.trim())
    .filter(Boolean)
    .toSorted((a, b) => b.length - a.length)

/**
 * Gives the run what `E2E_ENV` holds, a `.env` file in one variable, and keeps its values out of
 * GitHub's log. Returns the names of the variables.
 */
export const takeCredentials = (): string[] => {
  const given = parseEnv(process.env.E2E_ENV ?? "") as Record<string, string>
  delete process.env.E2E_ENV
  const lines = linesOf(Object.values(given))
  secrets = lines.map(expressionOf)
  if (process.env.GITHUB_ACTIONS)
    for (const line of lines)
      process.stdout.write(`::add-mask::${line.replaceAll("%", "%25")}\n`)
  Object.assign(process.env, given)
  return Object.keys(given)
}

/** Takes those values out of a text that is published, where GitHub's masks do nothing. */
export const hideCredentials = (text: string) =>
  secrets.reduce((hidden, secret) => hidden.replace(secret, MASK), text)

/** The one of these variables whose value is in a name, which is published as it is. */
export const credentialIn = (name: string, variables: string[]) =>
  variables.find((variable) =>
    linesOf([process.env[variable] ?? ""]).some((line) =>
      expressionOf(line).test(name),
    ),
  )
