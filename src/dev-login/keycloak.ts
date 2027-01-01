import { isLoopback, readJson, send } from "./http.js"
import type { Account, Credentials, KeycloakAnswer } from "./types.js"

const REALM = /^(.*)\/realms\/([^/]+)\/?$/

/**
 * Left on the accounts this package creates for a while, as the label of their password: Keycloak
 * drops an attribute that the realm does not declare.
 */
const MARK = "dev-login until "

/** The time a label of `markUntil` gives. Any other label is someone else's, even one that resembles it. */
const readMark = (label = "") => {
  const end = new Date(label.slice(MARK.length))
  const isOurs =
    !Number.isNaN(end.getTime()) && label === `${MARK}${end.toISOString()}`
  return isOurs ? end.getTime() : undefined
}

const LOCAL_ADMIN: Credentials = { username: "admin", password: "admin" }

/** Whether accounts may be created there: never in a Keycloak other people use. */
export const isLocalKeycloak = (authority: string) =>
  isLoopback(authority) && REALM.test(authority)

/** Keycloak's admin API for the realm at `authority`. */
export const keycloakAdmin = (
  authority: string,
  credentials: Credentials = LOCAL_ADMIN,
) => {
  const [, server, realm] = REALM.exec(authority) ?? []

  const signIn = async () => {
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
      throw new Error(`Keycloak refused its administrator at ${server}`)
    return answer.access_token
  }

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    type = "application/json",
  ): Promise<KeycloakAnswer> => {
    if (!server || !realm)
      throw new Error(`${authority} is not the address of a Keycloak realm`)
    const reply = await send(`${server}/admin/realms/${realm}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${await signIn()}`,
        "Content-Type": type,
      },
      ...(body !== undefined && {
        body: type === "text/plain" ? String(body) : JSON.stringify(body),
      }),
    })
    if (reply.status >= 400)
      throw Object.assign(
        new Error(`Keycloak: ${method} ${path}: ${reply.status} ${reply.text}`),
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
    if (!id) throw new Error(`Keycloak did not create ${username}`)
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
    if (!created) throw new Error(`Keycloak did not create ${username}`)
    return created
  }

  /** Deletes an account, unless it is gone already. */
  const deleteUser = (id: string) =>
    call("DELETE", `/users/${id}`).catch((error: { status?: number }) => {
      if (error.status !== 404) throw error
    })

  const findPassword = async (id: string) => {
    const { body } = await call("GET", `/users/${id}/credentials`)
    return (body as { id: string; type: string; userLabel?: string }[]).find(
      ({ type }) => type === "password",
    )
  }

  return {
    call,
    createUser,
    ensureUser,
    deleteUser,
    /** Marks an account as made by this package, for a time. */
    markUntil: async (id: string, end: number) => {
      const password = await findPassword(id)
      if (!password) throw new Error("Keycloak kept no password to mark")
      await call(
        "PUT",
        `/users/${id}/credentials/${password.id}/userLabel`,
        `${MARK}${new Date(end).toISOString()}`,
        "text/plain",
      )
    },
    /** Deletes the accounts whose mark is over, among those found by `search` that `isOurs` accepts. */
    deleteExpired: async (
      search: string,
      isOurs: (user: { id: string; username: string }) => boolean,
    ) => {
      const query = new URLSearchParams({ username: search, max: "1000" })
      const { body } = await call("GET", `/users?${query}`)
      for (const user of body as { id: string; username: string }[]) {
        if (!isOurs(user)) continue
        // Another dev server can delete it meanwhile.
        const password = await findPassword(user.id).catch(() => undefined)
        const end = readMark(password?.userLabel)
        if (end !== undefined && end < Date.now()) await deleteUser(user.id)
      }
    },
  }
}
