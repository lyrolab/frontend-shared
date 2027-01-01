import { randomBytes } from "node:crypto"
import { openCookieSession } from "./cookieSession.js"
import { isLocalKeycloak, keycloakAdmin } from "./keycloak.js"
import { openOidcSession } from "./oidcSession.js"
import { completeAccount, type ResolvedSite } from "./sites.js"
import type { Account, PreparedAccount, Session, Site } from "./types.js"

const MINUTE = 60_000
const DEFAULT_LOAN_MINUTES = 10
/** How long the accounts of a killed dev server stay when they were still being prepared. */
const LONGEST_PREPARATION = 60 * MINUTE
const MEMBER_PREFIX = "new-member-"

const openSession = (
  site: Site,
  origin: string,
  account: Account,
): Promise<Session> =>
  site.session === "cookie"
    ? openCookieSession(site, origin, account)
    : openOidcSession(site, account)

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

interface Taken {
  account: Account
  /** Its id in the local Keycloak, for an account created there. */
  id?: string
  /** Says when other dev servers may delete the account, should this one be gone. */
  markUntil?: (end: number) => Promise<unknown>
  giveBack: () => unknown
}

/** Borrows or creates an account nobody else has. */
const take = async ({ site }: ResolvedSite, like: string): Promise<Taken> => {
  const { authority, keycloakAdmin: admin, pool } = site
  const name = `${MEMBER_PREFIX}${randomBytes(4).toString("hex")}`
  if (pool) {
    const account = completeAccount(name, await pool.borrow(like), like)
    return { account, giveBack: () => pool.giveBack(account) }
  }
  if (!isLocalKeycloak(authority))
    throw new Error(
      `No account is created at ${authority}, which is not on this machine: give the site a pool`,
    )
  const account = completeAccount(name, {}, like)
  const keycloak = keycloakAdmin(authority, admin)
  const id = await keycloak.createUser(account)
  const giveBack = () => keycloak.deleteUser(id)
  const markUntil = (end: number) => keycloak.markUntil(id, end)
  try {
    await markUntil(Date.now() + LONGEST_PREPARATION)
  } catch (error) {
    await giveBack()
    throw error
  }
  return { account, id, markUntil, giveBack }
}

interface Loan {
  place: ResolvedSite
  account: Account
  id?: string
  /** Nobody signs in with it any more, even when it could not be given back yet. */
  isOver: boolean
  end: () => Promise<void>
}

/** The accounts `newMember` has, by name. */
export type Loans = Map<string, Loan>

/** Who can sign in on this dev server: the named accounts, and those on loan. */
export const createAccounts = (
  sites: ResolvedSite[],
  loans: Loans,
  warn: (message: string) => void,
) => {
  const ready = new Map<string, Promise<unknown>>()
  let lastSearch = 0

  const prepareOnce = (place: ResolvedSite, account: Account) => {
    const known = ready.get(account.name)
    if (known) return known
    const prepare = async () => {
      const { authority, keycloakAdmin: admin, prepare: fill } = place.site
      const id = isLocalKeycloak(authority)
        ? await keycloakAdmin(authority, admin).ensureUser(account)
        : undefined
      await fill?.(describe(place, account, id))
    }
    const preparing = prepare()
    ready.set(account.name, preparing)
    preparing.catch(() => ready.delete(account.name))
    return preparing
  }

  /** Deletes what dev servers that were killed left in the local Keycloak. */
  const deleteForgotten = async () => {
    if (Date.now() - lastSearch < MINUTE) return
    lastSearch = Date.now()
    const isOnLoan = (id: string) =>
      [...loans.values()].some((loan) => loan.id === id)
    await Promise.allSettled(
      sites
        .filter(({ site }) => !site.pool && isLocalKeycloak(site.authority))
        .map(({ site }) =>
          keycloakAdmin(site.authority, site.keycloakAdmin).deleteExpired(
            MEMBER_PREFIX,
            isOnLoan,
          ),
        ),
    )
  }
  void deleteForgotten()

  const lend = async (
    place: ResolvedSite,
    like: string,
    isAbandoned: () => boolean,
  ) => {
    void deleteForgotten()
    const { site } = place
    const { account, id, markUntil, giveBack } = await take(place, like)
    const duration = (site.loanMinutes ?? DEFAULT_LOAN_MINUTES) * MINUTE
    let isClean = true
    let timer: NodeJS.Timeout | undefined
    let ending: Promise<void> | undefined

    const endIn = (delay: number) => {
      timer = setTimeout(() => void loan.end().catch(() => {}), delay)
      timer.unref()
    }
    const finish = async () => {
      clearTimeout(timer)
      if (!isClean) await site.cleanUp?.(describe(place, account, id))
      isClean = true
      await giveBack()
      loans.delete(account.name)
    }
    const loan: Loan = {
      place,
      account,
      id,
      isOver: false,
      end: () => {
        loan.isOver = true
        ending ??= finish().catch((error: unknown) => {
          ending = undefined
          warn(`${account.name} could not be given back. Trying again soon.`)
          endIn(Math.min(duration, MINUTE))
          throw error
        })
        return ending
      },
    }
    loans.set(account.name, loan)

    try {
      if (!isAbandoned()) {
        isClean = false
        await site.prepare?.(describe(place, account, id))
      }
      if (isAbandoned())
        throw new Error("Whoever asked for the account has left")
      await markUntil?.(Date.now() + duration)
    } catch (error) {
      await loan.end().catch(() => {})
      throw error
    }
    // A journey that was killed gives nothing back.
    endIn(duration)
    return account
  }

  return {
    find: (name: string) => {
      const loan = loans.get(name)
      if (loan && !loan.isOver)
        return { place: loan.place, account: loan.account }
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
