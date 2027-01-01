import { randomBytes } from "node:crypto"
import { openCookieSession } from "./cookieSession.js"
import { isLocalKeycloak, keycloakAdmin } from "./keycloak.js"
import { openOidcSession } from "./oidcSession.js"
import { completeAccount, type ResolvedSite } from "./sites.js"
import { createListPool } from "./pool.js"
import type { Account, Pool, PreparedAccount, Session, Site } from "./types.js"

const DEFAULT_LOAN_MINUTES = 10

const openSession = (
  site: Site,
  origin: string,
  account: Account,
): Promise<Session> =>
  site.session === "cookie"
    ? openCookieSession(site, origin, account)
    : openOidcSession(site, account)

interface Loan {
  place: ResolvedSite
  account: Account
  end: () => Promise<void>
}

/** Who can sign in on this dev server: the named accounts, and those `newMember` has. */
export const createAccounts = (
  sites: ResolvedSite[],
  warn: (message: string) => void,
) => {
  const ready = new Map<string, Promise<unknown>>()
  const loans = new Map<string, Loan>()
  const pools = new Map<ResolvedSite, Pool>()
  for (const place of sites) {
    const { pool } = place.site
    if (pool)
      pools.set(place, Array.isArray(pool) ? createListPool(pool) : pool)
  }

  const describe = (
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

  /** Makes an account exist, in the identity server and in the app. */
  const prepare = async (
    place: ResolvedSite,
    account: Account,
    onId?: (id: string) => void,
  ) => {
    const { authority, keycloakAdmin: admin, prepare: fill } = place.site
    const id = isLocalKeycloak(authority)
      ? await keycloakAdmin(authority, admin).ensureUser(account)
      : undefined
    if (id) onId?.(id)
    await fill?.(describe(place, account, id))
  }

  const prepareOnce = (place: ResolvedSite, account: Account) => {
    const known = ready.get(account.name)
    if (known) return known
    const preparing = prepare(place, account)
    ready.set(account.name, preparing)
    preparing.catch(() => ready.delete(account.name))
    return preparing
  }

  /** An account nobody else has, until `end`. */
  const take = async (place: ResolvedSite, like: string) => {
    const name = `new-member-${randomBytes(4).toString("hex")}`
    const pool = pools.get(place)
    if (pool) {
      const account = completeAccount(name, await pool.borrow(like), like)
      return { account, giveBack: () => pool.giveBack(account) }
    }
    const { authority, keycloakAdmin: admin } = place.site
    if (!isLocalKeycloak(authority))
      throw new Error(
        `No account is created at ${authority}, which is not on this machine: give the site a pool`,
      )
    const account = completeAccount(name, {}, like)
    const keycloak = keycloakAdmin(authority, admin)
    return {
      account,
      giveBack: (id?: string) => id && keycloak.deleteUser(id),
    }
  }

  const lend = async (place: ResolvedSite, like: string) => {
    const { account, giveBack } = await take(place, like)
    let id: string | undefined
    const end = async () => {
      if (!loans.delete(account.name)) return
      clearTimeout(timer)
      try {
        await place.site.cleanUp?.(describe(place, account, id))
      } finally {
        await giveBack(id)
      }
    }
    const minutes = place.site.loanMinutes ?? DEFAULT_LOAN_MINUTES
    // A journey that was killed gives nothing back.
    const timer = setTimeout(() => {
      end().catch(() => warn(`${account.name} could not be given back`))
    }, minutes * 60_000)
    timer.unref()
    loans.set(account.name, { place, account, end })
    try {
      await prepare(place, account, (made) => {
        id = made
      })
    } catch (error) {
      await end().catch(() => {})
      throw error
    }
    return account
  }

  return {
    find: (name: string) => {
      const loan = loans.get(name)
      if (loan) return { place: loan.place, account: loan.account }
      for (const place of sites) {
        const account = place.named.find((named) => named.name === name)
        if (account) return { place, account }
      }
      return undefined
    },
    signIn: async (place: ResolvedSite, account: Account) => {
      if (!loans.has(account.name)) await prepareOnce(place, account)
      return openSession(place.site, place.origin, account)
    },
    lend,
    giveBack: async (name: string) => loans.get(name)?.end(),
  }
}

export type Accounts = ReturnType<typeof createAccounts>
