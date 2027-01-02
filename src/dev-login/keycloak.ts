import {
  DevLoginError,
  expectAllowed,
  isHttpAddress,
  isLoopback,
  messageOf,
  readJson,
  send,
} from "./http.js"
import type { Account, Credentials, KeycloakAnswer } from "./types.js"

const REALM = /^(.*)\/realms\/([^/]+)\/?$/

const LOCAL_ADMIN: Credentials = { username: "admin", password: "admin" }

/** Whether accounts may be created there: never in a Keycloak other people use. */
export const isLocalKeycloak = (authority: string) =>
  isHttpAddress(authority) && isLoopback(authority) && REALM.test(authority)

/** Whether a request stays in the realm, and only adds or removes what an existing user has. */
const keepsAccounts = (method: string, realm: string, { pathname }: URL) =>
  `${pathname}/`.startsWith(`${realm}/`) &&
  (["GET", "PUT"].includes(method) ||
    /^\/users\/[\w-]+\/[\w-]+(?:\/|$)/.test(pathname.slice(realm.length)))

/**
 * Keycloak's admin API for the realm at `authority`. On another machine, it answers only for the
 * realm that `hosted` names, needs the administrator's credentials, and neither creates nor deletes
 * an account.
 */
export const keycloakAdmin = (
  authority: string,
  given?: Credentials,
  hosted?: string,
) => {
  const [, server, realm] = REALM.exec(authority) ?? []
  const isLocal = isLocalKeycloak(authority)
  const credentials = given ?? (isLocal ? LOCAL_ADMIN : undefined)

  const signIn = async () => {
    if (!credentials)
      throw new DevLoginError(
        `${authority} is not on this machine: give the credentials of its administrator`,
      )
    const { text } = await send(
      `${server}/realms/master/protocol/openid-connect/token`,
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "password",
          client_id: "admin-cli",
          ...credentials,
        }),
      },
    )
    const answer = readJson(text) as { access_token?: string } | undefined
    if (!answer?.access_token)
      throw new DevLoginError(`Keycloak refused its administrator at ${server}`)
    return answer.access_token
  }

  const call = async (
    method: string,
    path: string,
    body?: unknown,
  ): Promise<KeycloakAnswer> => {
    if (!server || !realm)
      throw new DevLoginError(
        `${authority} is not the address of a Keycloak realm`,
      )
    expectAllowed({ authority, hosted })
    const base = new URL(`${server}/admin/realms/${realm}`)
    const url = new URL(`${base.href}${path}`)
    if (!isLocal && !keepsAccounts(method.toUpperCase(), base.pathname, url))
      throw new DevLoginError(
        `Nothing is created or deleted at ${authority}, which is not on this machine, and no other realm is reached: ${method} ${path}`,
      )
    const reply = await send(url.href, {
      method,
      headers: {
        Authorization: `Bearer ${await signIn()}`,
        "Content-Type": "application/json",
      },
      ...(body !== undefined && {
        body: JSON.stringify(body),
      }),
    })
    if (reply.status >= 400)
      throw Object.assign(
        new DevLoginError(
          `Keycloak: ${method} ${path}: ${reply.status}`,
          reply.text,
        ),
        { status: reply.status },
      )
    return { body: readJson(reply.text), location: reply.headers.location }
  }

  const findUser = async (username: string) => {
    const query = new URLSearchParams({ username, exact: "true" })
    const { body } = await call("GET", `/users?${query}`)
    return (body as { id: string }[])[0]?.id
  }

  /** The id of a new account. Fails when the name is taken. */
  const createUser = async ({
    username,
    password,
    email = username,
    name = username,
  }: Credentials & Partial<Account>): Promise<string> => {
    const { location } = await call("POST", "/users", {
      username,
      email,
      emailVerified: true,
      enabled: true,
      // Keycloak refuses a password grant to an account whose profile is incomplete.
      firstName: name,
      lastName: "Test",
      credentials: [{ type: "password", value: password, temporary: false }],
    })
    const id = location?.split("/").pop()
    if (!id) throw new DevLoginError(`Keycloak did not create ${username}`)
    return id
  }

  /** The id of the account, which is created when it does not exist. */
  const ensureUser = async (
    account: Credentials & Partial<Account>,
  ): Promise<string> => {
    const { username } = account
    const known = await findUser(username)
    if (known) return known
    try {
      return await createUser(account)
    } catch (error) {
      // Another checkout on this machine can create the same account at the same time.
      if ((error as { status?: number }).status !== 409) throw error
    }
    const created = await findUser(username)
    if (!created) throw new DevLoginError(`Keycloak did not create ${username}`)
    return created
  }

  /** Deletes an account, unless it is gone already. */
  const deleteUser = (id: string) =>
    call("DELETE", `/users/${id}`).catch((error: { status?: number }) => {
      if (error.status !== 404) throw error
    })

  return {
    call,
    createUser,
    ensureUser,
    deleteUser,
    /** Deletes the accounts found by `search` whose username `isOver` accepts, as many as it can. */
    deleteUsers: async (
      search: string,
      isOver: (username: string) => boolean,
    ) => {
      const query = new URLSearchParams({ username: search, max: "1000" })
      const { body } = await call("GET", `/users?${query}`)
      const failures: string[] = []
      for (const { id, username } of body as { id: string; username: string }[])
        if (isOver(username))
          await deleteUser(id).catch((error: unknown) =>
            failures.push(`${username}: ${messageOf(error)}`),
          )
      if (failures.length > 0) throw new Error(failures.join("\n"))
    },
  }
}
