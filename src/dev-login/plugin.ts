import { statSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { dirname, resolve } from "node:path"
import type { Plugin, ViteDevServer } from "vite"
import { createAccounts, type Accounts } from "./accounts.js"
import { findUp, originOf } from "./address.js"
import { addressOf, findRefusal } from "./guard.js"
import { readJson } from "./http.js"
import { renderPage, type PageContent } from "./page.js"
import { MEMBERS_PATH, SESSION_PATH, SIGN_IN_PATH } from "./paths.js"
import { resolveSites, type ResolvedSite } from "./sites.js"
import type { SessionDefinition } from "./types.js"

const SESSION_FILE = "e2e/session.ts"
const LONGEST_BODY = 10_000

export interface DevLoginOptions {
  /** The file that describes the app's accounts and session, from Vite's root: the nearest `e2e/session.ts` by default. */
  session?: string
  /** The address a browser opens the dev server at, when something other than `worker up` stands in front of it. */
  origin?: string
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message)
  }
}

const readBody = async (request: IncomingMessage) => {
  let text = ""
  for await (const chunk of request) {
    text += String(chunk)
    if (text.length > LONGEST_BODY) throw new Refusal(413, "Too long")
  }
  return (readJson(text) ?? {}) as Record<string, unknown>
}

const answer = (
  response: ServerResponse,
  status: number,
  type: string,
  body: string,
  headers: Record<string, string | string[]> = {},
) => {
  // Vite lets every local site read its answers.
  for (const name of response.getHeaderNames())
    if (name.startsWith("access-control-")) response.removeHeader(name)
  response.writeHead(status, {
    "Content-Type": `${type}; charset=utf-8`,
    "Cache-Control": "no-store",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    ...headers,
  })
  response.end(body)
}

const answerJson = (
  response: ServerResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string | string[]>,
) => answer(response, status, "application/json", JSON.stringify(body), headers)

interface Served {
  sites: ResolvedSite[]
  accounts: Accounts
}

/** When each file last changed. */
const stampOf = (files: string[]) =>
  files.map((file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs).join()

/** Loads the session file when it is first needed, and again once it or a file it imports has changed. */
const createLoader = (server: ViteDevServer, { session }: DevLoginOptions) => {
  const { root, logger, mode, envDir } = server.config
  const file = session ? resolve(root, session) : findUp(root, SESSION_FILE)
  let files = file ? [file] : []
  let loaded: { key: string; served: Promise<Served> } | undefined

  const load = async (origin: string): Promise<Served> => {
    if (!file) throw new Error(`No ${SESSION_FILE} beside or above ${root}`)
    const { loadEnv, runnerImport } = await import("vite")
    const { module, dependencies } = await runnerImport<{
      default?: SessionDefinition
    }>(file, { root: dirname(file), logLevel: "silent" })
    files = [file, ...dependencies.map((path) => resolve(dirname(file), path))]
    const { default: definition } = module
    if (!definition) throw new Error(`${file} has no default export`)
    const env = { ...(envDir && loadEnv(mode, envDir, "")), ...process.env }
    const sites = resolveSites(
      typeof definition === "function"
        ? await definition({ env, origin })
        : definition,
      origin,
    )
    return {
      sites,
      accounts: createAccounts(sites, (message) => logger.warn(message)),
    }
  }

  const keyOf = (origin: string) => `${origin} ${stampOf(files)}`

  return (origin: string) => {
    if (loaded && loaded.key === keyOf(origin)) return loaded.served
    const current = { key: keyOf(origin), served: load(origin) }
    loaded = current
    current.served.then(
      () => {
        current.key = keyOf(origin)
      },
      () => {
        if (loaded === current) loaded = undefined
      },
    )
    return current.served
  }
}

const serve = async (
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  { sites, accounts }: Served,
  origin: string,
) => {
  const here = sites.filter((site) => site.origin === origin)
  const named = here.flatMap((site) => site.named)

  const find = (name: string) => {
    const found = accounts.find(name)
    if (!found) throw new Refusal(404, `No account is named ${name}`)
    if (found.place.origin !== origin)
      throw new Refusal(
        421,
        `${name} signs in at ${found.place.origin}${SIGN_IN_PATH}`,
        { at: found.place.origin },
      )
    return found
  }

  const showPage = () => {
    const name = url.searchParams.get("as")
    const content = {
      accounts: named,
      elsewhere: sites
        .filter((site) => site.origin !== origin)
        .flatMap((site) =>
          site.named.map((account) => ({
            name: account.name,
            origin: site.origin,
          })),
        ),
    }
    const show = (
      status: number,
      more: Pick<PageContent, "message" | "signIn">,
    ) => {
      const { html, policy } = renderPage({ ...content, ...more })
      answer(response, status, "text/html", html, {
        "Content-Security-Policy": policy,
      })
    }
    if (name === null) return show(200, {})
    try {
      const { place } = find(name)
      return show(200, { signIn: { name, home: place.site.home ?? "/" } })
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      return show(error.status, { message: error.message })
    }
  }

  const openSession = async () => {
    const { as: name } = await readBody(request)
    const { place, account } = find(String(name))
    const { storage, cookies } = await accounts.signIn(place, account)
    answerJson(response, 200, { storage }, { "Set-Cookie": cookies })
  }

  const lend = async () => {
    const { like = named[0]?.name } = await readBody(request)
    const { place, account } = find(String(like))
    const lent = await accounts.lend(place, account.like)
    // Whoever waited for it may have left.
    if (response.destroyed) await accounts.giveBack(lent.name)
    else answerJson(response, 200, lent)
  }

  const giveBack = async () => {
    const { name } = await readBody(request)
    await accounts.giveBack(String(name))
    answerJson(response, 200, {})
  }

  const routes: Record<string, () => unknown> = {
    [`GET ${SIGN_IN_PATH}`]: showPage,
    [`POST ${SESSION_PATH}`]: openSession,
    [`POST ${MEMBERS_PATH}`]: lend,
    [`DELETE ${MEMBERS_PATH}`]: giveBack,
  }
  const route = routes[`${request.method} ${url.pathname.replace(/\/$/, "")}`]
  if (!route) throw new Refusal(404, "Not found")
  await route()
}

/**
 * Signs in without the form, in the dev server alone: a page at `/dev-login` for people, and the
 * addresses `signInAs` and `newMember` ask.
 */
export const devLogin = (options: DevLoginOptions = {}): Plugin => ({
  name: "lyrolab:dev-login",
  apply: "serve",
  enforce: "pre",
  configureServer(server) {
    const load = createLoader(server, options)

    const handle = async (
      request: IncomingMessage,
      response: ServerResponse,
      url: URL,
    ) => {
      const main = options.origin
        ? new URL(options.origin).origin
        : originOf(server)
      const served = main
        ? await load(main).catch((error: unknown) => error as Error)
        : new Error("The dev server's address is unknown: set `origin`")
      const origins =
        served instanceof Error
          ? [main].filter((origin) => origin !== undefined)
          : [...new Set(served.sites.map(({ origin }) => origin))]
      const refusal = findRefusal(request, origins)
      if (refusal) throw new Refusal(403, refusal)
      if (served instanceof Error) throw served
      await serve(request, response, url, served, addressOf(request, origins))
    }

    server.middlewares.use((request, response, next) => {
      const address = request.url ?? "/"
      const url = URL.canParse(address, "http://localhost")
        ? new URL(address, "http://localhost")
        : null
      if (!url || !`${url.pathname}/`.startsWith(`${SIGN_IN_PATH}/`)) {
        next()
        return
      }
      handle(request, response, url).catch((error: unknown) => {
        const { message } = error as Error
        const { status, details } =
          error instanceof Refusal ? error : new Refusal(500, message)
        if (response.headersSent) response.end()
        else answerJson(response, status, { error: message, ...details })
      })
    })
  },
})
