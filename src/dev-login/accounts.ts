import { randomBytes } from "node:crypto"
import { isLocalKeycloak, keycloakAdmin } from "./keycloak.js"
import { loanTime, MINUTE, startLoan, type Loan, type Taken } from "./loan.js"
import { hideFromErrors, runHook } from "./hook.js"
import { messageOf } from "./http.js"
import { describeAccount, openSession } from "./openSession.js"
import { completeAccount, type ResolvedSite } from "./sites.js"
import type { Account } from "./types.js"

const MEMBER_PREFIX = "new-member-"
/**
 * The username of an account `take` created, with when another dev server may delete it. The name
 * is the one thing Keycloak keeps of a creation that can say so: an account never lacks it.
 */
const MEMBER_USERNAME =
  /^(new-member-[0-9a-f]{8}-until-(\d{13}))@example\.test$/
/** What a loan may take besides its own time: a long preparation, or a clean-up that fails for hours. */
const MARGIN = 24 * 60 * MINUTE

/** Borrows or creates an account nobody else has. */
const take = async ({ site }: ResolvedSite, like: string): Promise<Taken> => {
  const { authority, keycloakAdmin: admin, pool } = site
  const end = Math.ceil(Date.now() + loanTime(site) + MARGIN)
  const name = `${MEMBER_PREFIX}${randomBytes(4).toString("hex")}-until-${end}`
  if (pool) {
    const given = await runHook(`\`pool.borrow\` of ${like}`, () =>
      pool.borrow(like),
    )
    hideFromErrors(given.password)
    const account = completeAccount(name, given, like)
    const giveBack = () =>
      runHook(`\`pool.giveBack\` of ${name}`, () => pool.giveBack(account))
    return { account, giveBack }
  }
  if (!isLocalKeycloak(authority))
    throw new Error(
      `No account is created at ${authority}, which is not on this machine: give the site a pool`,
    )
  const account = completeAccount(name, {}, like)
  const keycloak = keycloakAdmin(authority, admin)
  const id = await keycloak.createUser(account)
  return { account, id, giveBack: () => keycloak.deleteUser(id) }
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
      await runHook(`\`prepare\` of ${account.name}`, () =>
        fill?.(describeAccount(place, account, id)),
      )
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
    const isForgotten = (username: string) => {
      const [, name = "", end] = MEMBER_USERNAME.exec(username) ?? []
      return Number(end) < Date.now() && !loans.has(name)
    }
    const searches = sites
      .filter(({ site }) => !site.pool && isLocalKeycloak(site.authority))
      .map(({ site }) =>
        keycloakAdmin(site.authority, site.keycloakAdmin)
          .deleteUsers(MEMBER_PREFIX, isForgotten)
          .catch((error: unknown) =>
            warn(`Forgotten accounts are still there. ${messageOf(error)}`),
          ),
      )
    await Promise.all(searches)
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
