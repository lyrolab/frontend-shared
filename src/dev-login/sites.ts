import { isHttpAddress } from "./http.js"
import type { Account, Credentials, SessionDefinition, Site } from "./types.js"

/** Long enough for the password policies of our realms, and worth nothing: only a local Keycloak knows it. */
const LOCAL_PASSWORD = "local-password"

export const defineSession = (
  definition: SessionDefinition,
): SessionDefinition => definition

/** A site at its own address, with every detail of its accounts. */
export interface ResolvedSite {
  site: Site
  origin: string
  named: Account[]
}

export const completeAccount = (
  name: string,
  given: Partial<Credentials> & { email?: string } = {},
  like = name,
): Account => {
  const username = given.username ?? given.email ?? `${name}@example.test`
  return {
    name,
    like,
    username,
    password: given.password ?? LOCAL_PASSWORD,
    email:
      given.email ??
      (username.includes("@") ? username : `${username}@example.test`),
  }
}

const addressOf = ({ subdomain }: Site, origin: string) => {
  if (!subdomain) return origin
  const url = new URL(origin)
  url.hostname = `${subdomain}.${url.hostname}`
  if (!url.hostname.startsWith(`${subdomain}.`))
    throw new Error(`${origin} has no subdomain: use a localhost name`)
  return url.origin
}

/** The sites of a definition, at the addresses they have on this dev server. */
export const resolveSites = (
  definition: Site | Site[],
  origin: string,
): ResolvedSite[] => {
  const sites = [definition].flat().map((site) => {
    if (!isHttpAddress(site.authority))
      throw new Error(`the \`authority\` ${site.authority} is not an address`)
    return {
      site,
      origin: addressOf(site, origin),
      named: Object.entries(site.accounts ?? { member: {} }).map(
        ([name, given]) => completeAccount(name, given),
      ),
    }
  })
  const names = sites.flatMap(({ named }) => named.map(({ name }) => name))
  const twice = names.find((name, index) => names.indexOf(name) !== index)
  if (twice) throw new Error(`Two accounts are named ${twice}`)
  return sites
}
