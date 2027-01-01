import { hideFromErrors } from "./hook.js"
import { send } from "./http.js"
import type { CookieSite, Credentials, Session } from "./types.js"

const MOST_STEPS = 20

const ENTITIES: Record<string, string> = {
  "&quot;": '"',
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
}

const unescapeHtml = (text: string) =>
  text
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number(code)),
    )
    .replace(/&#x([\da-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&(?:quot|lt|gt|amp);/g, (entity) => ENTITIES[entity] ?? entity)

const attributesOf = (tag: string): Record<string, string> =>
  Object.fromEntries(
    [...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(
      ([, name = "", double, single]) => [
        name.toLowerCase(),
        unescapeHtml(double ?? single ?? ""),
      ],
    ),
  )

/** The form that asks who signs in, filled in. */
const fillSignInForm = (
  html: string,
  page: string,
  { username, password }: Credentials,
) => {
  for (const [form] of html.matchAll(/<form\b[\s\S]*?<\/form>/gi)) {
    const fields = new URLSearchParams()
    let asks = false
    let hasPassword = false
    for (const [tag] of form.matchAll(/<input\b[^>]*>/gi)) {
      const { name, type = "text", value = "" } = attributesOf(tag)
      const isPassword = type === "password"
      const isName = name === "username" || name === "email"
      hasPassword ||= isPassword
      asks ||= isPassword || (isName && type !== "hidden")
      if (isPassword) fields.set(name ?? "password", password)
      else if (isName) fields.set(name, username)
      else if (name && type === "hidden") fields.set(name, value)
    }
    const { action = "" } = attributesOf(/<form\b[^>]*>/i.exec(form)?.[0] ?? "")
    if (asks) return { url: new URL(action, page).href, fields, hasPassword }
  }
  return null
}

const isOver = (line: string) => {
  const age = /;\s*max-age=(-?\d+)/i.exec(line)?.[1]
  if (age !== undefined) return Number(age) <= 0
  const end = /;\s*expires=([^;]+)/i.exec(line)?.[1]
  return end !== undefined && Date.parse(end) <= Date.now()
}

const nameOf = (line: string) => line.slice(0, line.indexOf("=")).trim()

const valueOf = (line: string) => /=([^;]*)/.exec(line)?.[1]

/** The `Set-Cookie` lines of every host met on the way, told apart by host name as browsers do. */
const createJar = () => {
  const hosts = new Map<string, Map<string, string>>()
  const linesOf = (url: string) => [
    ...(hosts.get(new URL(url).hostname)?.values() ?? []),
  ]
  return {
    linesOf,
    keep: (url: string, lines: string[]) => {
      const { hostname } = new URL(url)
      const kept = hosts.get(hostname) ?? new Map<string, string>()
      hosts.set(hostname, kept)
      for (const line of lines) {
        kept.delete(nameOf(line))
        if (!isOver(line)) kept.set(nameOf(line), line)
      }
    },
    header: (url: string) =>
      linesOf(url)
        .map((line) => line.split(";", 1)[0])
        .join("; "),
  }
}

/** A new session, by following the app's own sign-in from page to page. */
export const openCookieSession = async (
  { authority, signInPath }: CookieSite,
  origin: string,
  credentials: Credentials,
): Promise<Session> => {
  const jar = createJar()
  const start = new URL(signInPath, origin).href
  let step: { url: string; fields?: URLSearchParams } = { url: start }
  let gavePassword = false

  for (let count = 0; count < MOST_STEPS; count++) {
    const { url, fields } = step
    const cookie = jar.header(url)
    const reply = await send(url, {
      method: fields ? "POST" : "GET",
      headers: { Accept: "text/html", ...(cookie && { Cookie: cookie }) },
      ...(fields && { body: fields }),
    })
    jar.keep(url, reply.cookies)
    hideFromErrors(...reply.cookies.map(valueOf))

    const isApp = new URL(url).origin === origin
    const isNew = reply.cookies.some((line) => !isOver(line))
    if (isApp && gavePassword && isNew)
      return {
        cookies: jar.linesOf(origin),
        headers: { Cookie: jar.header(origin) },
      }
    const { location } = reply.headers
    if (location) {
      step = { url: new URL(location, url).href }
      continue
    }
    if (isApp && gavePassword) break

    const form = fillSignInForm(reply.text, url, credentials)
    const { origin: site, pathname } = new URL(url)
    if (!form)
      throw new Error(
        `No sign-in form at ${site}${pathname} (${reply.status}), reached from ${start}`,
      )
    if (gavePassword)
      throw new Error(`The identity server refused ${credentials.username}`)
    const receiver = new URL(form.url).origin
    if (receiver !== origin && receiver !== new URL(authority).origin)
      throw new Error(
        `The sign-in form at ${site} belongs to ${receiver}, not to ${authority}`,
      )
    gavePassword = form.hasPassword
    step = { url: form.url, fields: form.fields }
  }
  throw new Error(`The sign-in that starts at ${start} gives no cookie`)
}
