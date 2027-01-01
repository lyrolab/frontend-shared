import { openSession, describeAccount } from "./openSession.js"
import type { ResolvedSite } from "./sites.js"
import type { Account, Session } from "./types.js"

export const MINUTE = 60_000
const DEFAULT_LOAN_MINUTES = 10
/** How far ahead a dev server keeps the mark of an account it holds. */
const LEASE = 10 * MINUTE

/** An account nobody else has. */
export interface Taken {
  account: Account
  /** Its id in the local Keycloak, for an account created there. */
  id?: string
  /** Says until when no other dev server may delete the account. */
  markUntil?: (end: number) => Promise<unknown>
  giveBack: () => unknown
}

export const mark = ({ markUntil }: Taken) => markUntil?.(Date.now() + LEASE)

export interface Loan {
  place: ResolvedSite
  account: Account
  id?: string
  /** Nobody signs in with it any more, even when it could not be given back yet. */
  isOver: () => boolean
  /** Runs the site's `prepare`, then starts to count the time of the loan. */
  prepare: (isAbandoned: () => boolean) => Promise<void>
  signIn: () => Promise<Session>
  /** Cleans up and gives the account back. Once it failed, it is tried again until it succeeds. */
  end: () => Promise<void>
}

/** Holds an account until it is given back, which `end` alone does. */
export const startLoan = (
  place: ResolvedSite,
  taken: Taken,
  onGivenBack: () => void,
  warn: (message: string) => void,
): Loan => {
  const { site, origin } = place
  const { account, id, giveBack } = taken
  const duration = (site.loanMinutes ?? DEFAULT_LOAN_MINUTES) * MINUTE
  const inProgress = new Set<Promise<unknown>>()
  let isOver = false
  let isClean = true
  let ending: Promise<void> | undefined
  let timer: NodeJS.Timeout | undefined
  const marking = setInterval(
    () => void mark(taken)?.catch(() => {}),
    MINUTE,
  ).unref()

  const track = async <Result>(work: Promise<Result>) => {
    inProgress.add(work)
    try {
      return await work
    } finally {
      inProgress.delete(work)
    }
  }

  const expectOpen = () => {
    if (isOver) throw new Error(`${account.name} is no longer on loan`)
  }

  const endIn = (delay: number) => {
    timer = setTimeout(() => void end().catch(() => {}), delay).unref()
  }

  const finish = async () => {
    clearTimeout(timer)
    await Promise.allSettled(inProgress)
    if (!isClean) await site.cleanUp?.(describeAccount(place, account, id))
    isClean = true
    await giveBack()
    clearInterval(marking)
    onGivenBack()
  }

  const end = () => {
    isOver = true
    ending ??= finish().catch((error: unknown) => {
      ending = undefined
      warn(`${account.name} could not be given back. Trying again soon.`)
      endIn(Math.min(duration, MINUTE))
      throw error
    })
    return ending
  }

  return {
    place,
    account,
    id,
    isOver: () => isOver,
    prepare: async (isAbandoned) => {
      try {
        if (!isAbandoned()) {
          isClean = false
          const prepare = async () =>
            site.prepare?.(describeAccount(place, account, id))
          await track(prepare())
        }
        if (isAbandoned())
          throw new Error("Whoever asked for the account has left")
        expectOpen()
      } catch (error) {
        await end().catch(() => {})
        throw error
      }
      // A journey that was killed gives nothing back.
      endIn(duration)
    },
    signIn: async () => {
      expectOpen()
      const session = await track(openSession(site, origin, account))
      // The loan can end before the identity server answers.
      expectOpen()
      return session
    },
    end,
  }
}
