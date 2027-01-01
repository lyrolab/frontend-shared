import { randomBytes } from "node:crypto"
import { isLocalKeycloak, keycloakAdmin } from "./keycloak.js"
import { mark, MINUTE, startLoan, type Loan, type Taken } from "./loan.js"
import { describeAccount, openSession } from "./openSession.js"
import { completeAccount, type ResolvedSite } from "./sites.js"
import type { Account } from "./types.js"

const MEMBER_PREFIX = "new-member-"
/** The whole username `take` gives an account it creates. */
const MEMBER_USERNAME = /^new-member-[0-9a-f]{8}@example\.test$/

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
  const taken = {
    account,
    id,
    markUntil: (end: number) => keycloak.markUntil(id, end),
    giveBack: () => keycloak.deleteUser(id),
  }
  try {
    await mark(taken)
  } catch (error) {
    await taken.giveBack()
    throw error
  }
  return taken
}

/** The accounts `newMember` has, by name. */
export type Loans = Map<string, Loan>

/** An account someone can sign in with: a named one, or one on loan. */
interface Found {
  place: ResolvedSite
  account: Account
  loan?: Loan
}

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
      await fill?.(describeAccount(place, account, id))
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
            ({ id, username }) =>
              MEMBER_USERNAME.test(username) && !isOnLoan(id),
          ),
        ),
    )
  }
  void deleteForgotten()

  return {
    find: (name: string): Found | undefined => {
      const loan = loans.get(name)
      if (loan && !loan.isOver())
        return { place: loan.place, account: loan.account, loan }
      for (const place of sites) {
        const account = place.named.find((named) => named.name === name)
        if (account) return { place, account }
      }
      return undefined
    },
    signIn: async ({ place, account, loan }: Found) => {
      void deleteForgotten()
      if (loan) return loan.signIn()
      await prepareOnce(place, account)
      return openSession(place.site, place.origin, account)
    },
    lend: async (
      place: ResolvedSite,
      like: string,
      isAbandoned: () => boolean,
    ) => {
      void deleteForgotten()
      const taken = await take(place, like)
      const { account } = taken
      const forget = () => loans.delete(account.name)
      const loan = startLoan(place, taken, forget, warn)
      loans.set(account.name, loan)
      await loan.prepare(isAbandoned)
      return account
    },
    giveBack: async (name: string) => loans.get(name)?.end(),
  }
}

export type Accounts = ReturnType<typeof createAccounts>
