import { isLoopback, readJson, send } from "./http.js"
import type { Account, Credentials, KeycloakAnswer } from "./types.js"

const REALM = /^(.*)\/realms\/([^/]+)\/?$/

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
  ): Promise<KeycloakAnswer> => {
    if (!server || !realm)
      throw new Error(`${authority} is not the address of a Keycloak realm`)
    const reply = await send(`${server}/admin/realms/${realm}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${await signIn()}`,
        "Content-Type": "application/json",
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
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

  /** The id of the account, which is created when it does not exist. */
  const ensureUser = async ({
    username,
    password,
    email = username,
    name = username,
  }: Credentials & Partial<Account>): Promise<string> => {
    const known = await findUser(username)
    if (known) return known
    try {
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
      if (id) return id
    } catch (error) {
      // Another checkout on this machine can create the same account at the same time.
      if ((error as { status?: number }).status !== 409) throw error
    }
    const created = await findUser(username)
    if (!created) throw new Error(`Keycloak did not create ${username}`)
    return created
  }

  return {
    call,
    ensureUser,
    /** Deletes an account, unless it is gone already. */
    deleteUser: (id: string) =>
      call("DELETE", `/users/${id}`).catch((error: { status?: number }) => {
        if (error.status !== 404) throw error
      }),
  }
}
