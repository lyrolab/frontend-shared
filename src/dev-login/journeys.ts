import { test as base } from "@playwright/test"
import { newMember, type Member } from "./playwright.js"

export { expect } from "@playwright/test"
export { signInAs } from "./playwright.js"

export interface DevLoginFixtures {
  /** An account of the test's own, released when the test ends. */
  newMember: (options?: { like?: string }) => Promise<Member>
}

/** Playwright's `test`, with `newMember`. It asks the dev server at `baseURL`. */
export const test = base.extend<DevLoginFixtures>({
  newMember: async ({ baseURL }, provide) => {
    const members: Member[] = []
    await provide(async (options) => {
      if (!baseURL) throw new Error("newMember needs a `baseURL`")
      const member = await newMember({ devServer: baseURL, ...options })
      members.push(member)
      return member
    })
    await Promise.all(members.map(({ release }) => release()))
  },
})
