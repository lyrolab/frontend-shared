import { statSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { dirname, resolve } from "node:path"
import type { Plugin, ViteDevServer } from "vite"
import { createAccounts, type Accounts, type Loans } from "./accounts.js"
import { findUp, originOf } from "./address.js"
import { examine, isFromThisMachine, type Accepted } from "./guard.js"
import { runHook } from "./hook.js"
import { expectLocal, isLoopback, messageOf, readJson } from "./http.js"
import { renderPage, type PageContent } from "./page.js"
import { MEMBERS_PATH, SESSION_PATH, SIGN_IN_PATH } from "./paths.js"
import { resolveSites, type ResolvedSite } from "./sites.js"
import type { SessionDefinition } from "./types.js"

const SESSION_FILE = "e2e/session.ts"
const LONGEST_BODY = 10_000

/** The loans of each dev server of this process. Kept out of the plugin, which Vite makes again when it restarts. */
const registry = new Map<string, Loans>()

const loansOf = (root: string, origin: string) => {
  const key = JSON.stringify([root, origin])
  const loans: Loans = registry.get(key) ?? new Map()
  registry.set(key, loans)
  return loans
}

export interface DevLoginOptions {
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
const createLoader = (server: ViteDevServer) => {
  const { root, logger, mode, envDir } = server.config
  const file = findUp(root, SESSION_FILE)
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
        ? await runHook("its function", () => definition({ env, origin }))
        : definition,
      origin,
    )
    return {
      sites,
      accounts: createAccounts(sites, loansOf(root, origin), (message) =>
        logger.warn(message),
      ),
    }
  }

  const keyOf = (origin: string) => `${origin} ${stampOf(files)}`

  return (origin: string) => {
    if (loaded && loaded.key === keyOf(origin)) return loaded.served
    const served = load(origin).catch((error: unknown) => {
      throw new Error(`${SESSION_FILE} cannot be used: ${messageOf(error)}`)
    })
    const current = { key: keyOf(origin), served }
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
  path: string,
  { sites, accounts }: Served,
  { origin, isOwn }: Accepted,
) => {
  const here = sites.filter((site) => site.origin === origin)
  const named = here.flatMap((site) => site.named)

  const expectUsable = (name: string, place: ResolvedSite) => {
    if (place.origin !== origin)
      throw new Refusal(
        421,
        `${name} signs in at ${place.origin}${SIGN_IN_PATH}`,
        { at: place.origin },
      )
    expectLocal(place.site.authority)
  }

  const find = (name: string) => {
    const found = accounts.find(name)
    if (!found) throw new Refusal(404, `No account is named ${name}`)
    expectUsable(name, found.place)
    return found
  }

  const showPage = () => {
    const name = isOwn ? url.searchParams.get("as") : null
    const content = {
      accounts: here
        .filter(({ site }) => isLoopback(site.authority))
        .flatMap((site) => site.named),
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
    try {
      if (name === null) {
        for (const { site } of here) expectLocal(site.authority)
        return show(200, {})
      }
      find(name)
      return show(200, { signIn: name })
    } catch (error) {
      const status = error instanceof Refusal ? error.status : 500
      return show(status, { message: messageOf(error) })
    }
  }

  const openSession = async () => {
    const { as: name } = await readBody(request)
    const found = find(String(name))
    const { storage, cookies } = await accounts.signIn(found)
    answerJson(
      response,
      200,
      { storage, home: found.place.site.home ?? "/" },
      { "Set-Cookie": cookies },
    )
  }

  const lend = async () => {
    const { like = named[0]?.name } = await readBody(request)
    if (typeof like !== "string")
      throw new Refusal(400, "`like` names an account, or a kind of the pool")
    const known = accounts.find(like)
    const place =
      known?.place ?? [...here, ...sites].find(({ site }) => site.pool)
    if (!place) throw new Refusal(404, `No account is named ${like}`)
    expectUsable(like, place)
    const lent = await accounts.lend(
      place,
      known?.account.like ?? like,
      () => response.destroyed,
    )
    answerJson(response, 200, lent)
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
  const route = routes[`${request.method} ${path}`]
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
    const load = createLoader(server)
    const given = options.origin && new URL(options.origin).origin

    const handle = async (
      request: IncomingMessage,
      response: ServerResponse,
      url: URL,
    ) => {
      if (!isFromThisMachine(request))
        throw new Refusal(
          403,
          "The dev sign-in answers only the machine it runs on.",
        )
      const main = given ?? originOf(server)
      const served = main
        ? await load(main).catch((error: unknown) => error as Error)
        : new Error("The dev server's address is unknown: set `origin`")
      const origins =
        served instanceof Error
          ? [main].filter((origin) => origin !== undefined)
          : [...new Set(served.sites.map(({ origin }) => origin))]
      const path = url.pathname.replace(/\/$/, "")
      const examined = examine(request, path === SIGN_IN_PATH, origins)
      if ("refusal" in examined) throw new Refusal(403, examined.refusal)
      if (served instanceof Error) throw served
      await serve(request, response, url, path, served, examined)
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
