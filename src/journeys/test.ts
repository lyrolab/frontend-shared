import { test as base, type JourneyTest } from "../dev-login/journeys.js"
import { waitForScripts } from "./pageLoad.js"

/** Playwright's `test`, with `newMember`, and a `page` whose `goto` and `reload` wait for its scripts. */
export const test: JourneyTest = base.extend({
  page: async ({ page }, provide) => {
    await waitForScripts(page)
    await provide(page)
  },
})
