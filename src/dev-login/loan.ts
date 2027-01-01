import { runHook } from "./hook.js"
import { openSession, describeAccount } from "./openSession.js"
import type { ResolvedSite } from "./sites.js"
import type { Account, Session, Site } from "./types.js"

export const MINUTE = 60_000
const DEFAULT_LOAN_MINUTES = 10

export const loanTime = ({ loanMinutes = DEFAULT_LOAN_MINUTES }: Site) =>
  loanMinutes * MINUTE

/** An account nobody else has. */
export interface Taken {
  account: Account
  /** Its id in the local Keycloak, for an account created there. */
  id?: string
  giveBack: () => unknown
}

export interface Loan {
  place: ResolvedSite
  account: Account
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
  const inProgress = new Set<Promise<unknown>>()
  let isOver = false
  let isClean = true
  let ending: Promise<void> | undefined
  let timer: NodeJS.Timeout | undefined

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

  const open = () => track(openSession(site, origin, account))

  const signIn = async () => {
    expectOpen()
    const session = await open()
    // The loan can end before the identity server answers.
    expectOpen()
    return session
  }

  const settle = async () => {
    while (inProgress.size > 0) await Promise.allSettled(inProgress)
  }

  const endIn = (delay: number) => {
    timer = setTimeout(() => void end().catch(() => {}), delay).unref()
  }

  const finish = async () => {
    clearTimeout(timer)
    await settle()
    if (!isClean)
      await runHook(`\`cleanUp\` of ${account.name}`, () =>
        site.cleanUp?.(describeAccount(place, account, id, open)),
      )
    isClean = true
    await settle()
    await giveBack()
    onGivenBack()
  }

  const end = () => {
    isOver = true
    ending ??= finish().catch((error: unknown) => {
      ending = undefined
      const step = isClean ? "giving it back" : "its `cleanUp`"
      warn(`${account.name}: ${step} failed. Trying again soon.`)
      endIn(Math.min(loanTime(site), MINUTE))
      throw error
    })
    return ending
  }

  return {
    place,
    account,
    isOver: () => isOver,
    prepare: async (isAbandoned) => {
      try {
        if (!isAbandoned()) {
          isClean = false
          const preparing = runHook(`\`prepare\` of ${account.name}`, () =>
            site.prepare?.(describeAccount(place, account, id, signIn)),
          )
          await track(preparing)
        }
        if (isAbandoned())
          throw new Error("Whoever asked for the account has left")
        expectOpen()
      } catch (error) {
        await end().catch(() => {})
        throw error
      }
      // A journey that was killed gives nothing back.
      endIn(loanTime(site))
    },
    signIn,
    end,
  }
}
