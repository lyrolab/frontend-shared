import type { Page, Request } from "@playwright/test"

const LONGEST = 30_000
// Between a module that arrives and what it imports.
const QUIET = 500

/**
 * Makes `goto` and `reload` wait for the page's scripts too. A page rendered by the server imports
 * its app after its `load` event, and a dev server sends it in thousands of modules to a browser
 * that has none yet.
 */
export const waitForScripts = (page: Page) => {
  const loading = new Set<Request>()
  let lastChange = -Infinity
  page.on("request", (request) => {
    if (request.resourceType() !== "script") return
    loading.add(request)
    lastChange = performance.now()
  })
  const end = (request: Request) => {
    if (loading.delete(request)) lastChange = performance.now()
  }
  // The requests a new document interrupts never end.
  page.on("response", (response) => {
    const request = response.request()
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      loading.clear()
  })
  page.on("requestfinished", end)
  page.on("requestfailed", end)

  const settle = async () => {
    const start = performance.now()
    const isLoading = () =>
      loading.size > 0 || performance.now() - lastChange < QUIET
    while (isLoading() && performance.now() - start < LONGEST)
      await page.waitForTimeout(50)
  }
  const { goto, reload } = page
  page.goto = async (...given) => {
    const response = await goto.apply(page, given)
    await settle()
    return response
  }
  page.reload = async (...given) => {
    const response = await reload.apply(page, given)
    await settle()
    return response
  }
}
