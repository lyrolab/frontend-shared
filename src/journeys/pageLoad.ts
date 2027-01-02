import type { Page, Request } from "@playwright/test"

const LONGEST = 30_000
// Between a module that arrives and what it imports.
const QUIET = 500
const NEW_DOCUMENT = "journeyOpensDocument"

/**
 * Makes `goto` and `reload` wait for the page's scripts too. A page rendered by the server imports
 * its app after its `load` event, and a dev server sends it in thousands of modules to a browser
 * that has none yet.
 */
export const waitForScripts = async (page: Page) => {
  const loading = new Set<Request>()
  let lastChange = 0
  page.on("request", (request) => {
    if (request.resourceType() !== "script") return
    loading.add(request)
    lastChange = performance.now()
  })
  const end = (request: Request) => {
    if (loading.delete(request)) lastChange = performance.now()
  }
  page.on("requestfinished", end)
  page.on("requestfailed", end)
  // The requests a new document interrupts never end. Its own may start before its first script
  // runs, and always follow its response: only the earlier ones are forgotten.
  let earlier: Request[] = []
  page.on("response", (response) => {
    const request = response.request()
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      earlier = [...loading]
  })
  await page.exposeBinding(NEW_DOCUMENT, ({ frame }, hasResponse: boolean) => {
    if (frame !== page.mainFrame()) return
    for (const request of hasResponse ? earlier : loading)
      loading.delete(request)
  })
  // Runs in each new document, and not when a page only changes its address.
  await page.addInitScript(
    `window.${NEW_DOCUMENT}(location.protocol.startsWith("http"))`,
  )

  const settle = async () => {
    const start = performance.now()
    // The first script may still be to come.
    lastChange = start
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
