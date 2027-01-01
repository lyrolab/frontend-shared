import { openCookieSession } from "./cookieSession.js"
import { keycloakAdmin } from "./keycloak.js"
import { openOidcSession } from "./oidcSession.js"
import type { ResolvedSite } from "./sites.js"
import type { Account, PreparedAccount, Session, Site } from "./types.js"

export const openSession = (
  site: Site,
  origin: string,
  account: Account,
): Promise<Session> =>
  site.session === "cookie"
    ? openCookieSession(site, origin, account)
    : openOidcSession(site, account)

/** An account as `prepare` and `cleanUp` see it. */
export const describeAccount = (
  { site, origin }: ResolvedSite,
  account: Account,
  id?: string,
): PreparedAccount => ({
  ...account,
  ...(id && { id }),
  origin,
  headers: async () => (await openSession(site, origin, account)).headers,
  keycloak: keycloakAdmin(site.authority, site.keycloakAdmin).call,
})
