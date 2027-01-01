import type { Page } from "@playwright/test"
import { isLoopback, readJson, send } from "./http.js"
import { MEMBERS_PATH, PLACE_PATH, SESSION_PATH } from "./paths.js"
import type { Account, Session } from "./types.js"

const ask = async (
  devServer: string,
  method: string,
  path: string,
  body: object,
) => {
  const origin = new URL(devServer).origin
  const reply = await send(`${origin}${path}`, {
    method,
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const answer = readJson(reply.text) as
    | { error?: string; at?: string }
    | undefined
  return { origin, reply, answer }
}

type Asked = Awaited<ReturnType<typeof ask>>

const check = ({ origin, reply, answer }: Asked) => {
  if (reply.status === 200 && answer) return answer
  throw new Error(
    answer?.error ?? `${origin} has no dev sign-in (${reply.status})`,
  )
}

/** Asks for something at the address of the account's own site, which the dev server names when it is another one. */
const askItsSite = async (devServer: string, path: string, body: object) => {
  const asked = await ask(devServer, "POST", path, body)
  return asked.reply.status === 421 && asked.answer?.at
    ? ask(asked.answer.at, "POST", path, body)
    : asked
}

/** Shows an empty page at an address, without asking its server. The browser takes the cookies as if the server set them. */
const openEmptyPage = async (
  page: Page,
  origin = "",
  cookies: string[] = [],
) => {
  const isPlace = ({ pathname }: URL) => pathname === PLACE_PATH
  await page.route(isPlace, (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: {
        "Cache-Control": "no-store",
        ...(cookies.length > 0 && { "Set-Cookie": cookies.join("\n") }),
      },
      body: "<!doctype html><title>Signing in</title>",
    }),
  )
  try {
    await page.goto(`${origin}${PLACE_PATH}`)
  } finally {
    await page.unroute(isPlace)
  }
}

const findDevServer = async (page: Page) => {
  await openEmptyPage(page).catch(() => {
    throw new Error(
      "signInAs needs the address of the dev server: a `baseURL`, or its `devServer` option",
    )
  })
  return new URL(page.url()).origin
}

export interface SignInOptions {
  /** The address of the dev server: the page's `baseURL` by default. */
  devServer?: string
  /** Another local address of the app to open the session at, such as its built front end. */
  at?: string
}

/**
 * Gives a page a new session of an account, before the app's first page loads. The session is the
 * page's alone, or its browser context's when the app keeps it in a cookie or in local storage.
 */
export const signInAs = async (
  page: Page,
  account: string | Pick<Account, "name">,
  { devServer, at }: SignInOptions = {},
): Promise<void> => {
  if (at && !isLoopback(at))
    throw new Error(`${at} is not an address of this machine`)
  const name = typeof account === "string" ? account : account.name
  const asked = await askItsSite(
    devServer ?? (await findDevServer(page)),
    SESSION_PATH,
    { as: name },
  )
  const { storage } = check(asked) as Pick<Session, "storage">
  const place = at ? new URL(at).origin : asked.origin
  await openEmptyPage(page, place, asked.reply.cookies)
  if (storage)
    await page.evaluate(({ kind, entries }) => {
      const store = kind === "local" ? localStorage : sessionStorage
      for (const [key, value] of Object.entries(entries))
        store.setItem(key, value)
    }, storage)
}

/** An account nobody else uses, until it is released. */
export interface Member extends Account {
  release: () => Promise<void>
}

/** Creates an account of its own, or borrows one where the app has a pool. */
export const newMember = async ({
  devServer,
  like,
}: {
  /** The address of the dev server. */
  devServer: string
  /** The named account it resembles, or the kind to borrow from a pool: the site's first account by default. */
  like?: string
}): Promise<Member> => {
  const asked = await askItsSite(devServer, MEMBERS_PATH, { like })
  const account = check(asked) as Account
  return {
    ...account,
    release: async () => {
      check(
        await ask(asked.origin, "DELETE", MEMBERS_PATH, { name: account.name }),
      )
    },
  }
}
