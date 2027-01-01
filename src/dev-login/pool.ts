import type { Account, Credentials, Pool } from "./types.js"

type Lent = Credentials & { email?: string; like?: string }

/** Lends the accounts of a list one at a time. Whoever finds none free waits for its turn. */
export const createListPool = (accounts: Lent[]): Pool => {
  const free = [...accounts]
  const waiting: { like: string; take: (account: Lent) => void }[] = []
  const fits = (account: Lent, like: string) =>
    account.like === undefined || account.like === like

  return {
    borrow: async (like) => {
      if (!accounts.some((account) => fits(account, like)))
        throw new Error(`The pool has no account like ${like}`)
      const index = free.findIndex((account) => fits(account, like))
      const [found] = index === -1 ? [] : free.splice(index, 1)
      return (
        found ??
        new Promise<Lent>((take) => {
          waiting.push({ like, take })
        })
      )
    },
    giveBack: ({ username }: Account) => {
      const account = accounts.find((known) => known.username === username)
      if (!account || free.includes(account)) return
      const next = waiting.findIndex(({ like }) => fits(account, like))
      if (next === -1) free.push(account)
      else waiting.splice(next, 1)[0]?.take(account)
    },
  }
}
