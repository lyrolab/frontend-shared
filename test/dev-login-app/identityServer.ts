import { randomUUID } from "node:crypto"
import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"

// Plays the identity server: one realm with its password grant, its sign-in form and its admin API.

interface User {
  id: string
  username: string
  email: string
  password: string
  /** The label of its password. */
  label?: string
}

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url")

const readText = async (request: IncomingMessage) => {
  let text = ""
  for await (const chunk of request) text += String(chunk)
  return text
}

/** The admin API of the realm's users. */
const administer = (
  users: Map<string, User>,
  request: IncomingMessage,
  url: URL,
  text: string,
): { status: number; body?: unknown; headers?: object } => {
  if (request.headers.authorization !== "Bearer admin-token")
    return { status: 401 }
  const [, , , , , id, credentials] = url.pathname.split("/")
  if (credentials) {
    const user = users.get(id ?? "")
    if (!user) return { status: 404 }
    if (request.method === "GET")
      return {
        status: 200,
        body: [{ id: "password", type: "password", userLabel: user.label }],
      }
    if (request.headers["content-type"] !== "text/plain") return { status: 415 }
    user.label = text
    return { status: 204 }
  }
  if (request.method === "GET") {
    const name = url.searchParams.get("username") ?? ""
    const isExact = url.searchParams.get("exact") === "true"
    return {
      status: 200,
      body: [...users.values()].filter(({ username }) =>
        isExact ? username === name : username.includes(name),
      ),
    }
  }
  if (request.method === "DELETE")
    return { status: id && users.delete(id) ? 204 : 404 }
  const {
    username,
    email,
    credentials: [given],
  } = JSON.parse(text) as User & { credentials: { value: string }[] }
  if ([...users.values()].some((user) => user.username === username))
    return { status: 409 }
  const made = randomUUID()
  const password = given?.value ?? ""
  users.set(made, { id: made, username, email, password })
  return { status: 201, headers: { Location: `${url.href}/${made}` } }
}

export const startIdentityServer = async () => {
  const users = new Map<string, User>()
  const refreshTokens = new Map<string, string>()
  const codes = new Map<string, string>()
  const settings: { lifetime: number; slowness?: Promise<void> } = {
    lifetime: 300,
  }
  const requests: string[] = []
  const issued: string[] = []

  const findUser = (name: string | null) =>
    [...users.values()].find(
      ({ username, email }) => name === username || name === email,
    )

  const issue = (user: User, clientId: string, issuer: string) => {
    const now = Math.floor(Date.now() / 1000)
    const claims = { iss: issuer, sub: user.id, aud: clientId, iat: now }
    const sign = (more: object) =>
      `${encode({ alg: "none" })}.${encode({ ...claims, exp: now + settings.lifetime, jti: randomUUID(), ...more })}.signature`
    const refreshToken = `refresh-${randomUUID()}`
    refreshTokens.set(refreshToken, user.id)
    const answer = {
      access_token: sign({ typ: "Bearer" }),
      id_token: sign({ email: user.email, preferred_username: user.username }),
      refresh_token: refreshToken,
      session_state: randomUUID(),
      token_type: "Bearer",
      scope: "openid profile email",
      expires_in: settings.lifetime,
    }
    issued.push(answer.access_token, answer.id_token, answer.refresh_token)
    return answer
  }

  const server = createServer((request, response) => {
    void (async () => {
      const origin = `http://${request.headers.host}`
      const issuer = `${origin}/realms/app`
      const url = new URL(request.url ?? "/", origin)
      const text = await readText(request)
      const form = new URLSearchParams(text)
      const called = `${request.method} ${url.pathname}`
      requests.push(called)
      const json = (status: number, body: unknown, headers = {}) => {
        response.writeHead(status, {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
          ...headers,
        })
        response.end(JSON.stringify(body))
      }

      if (
        called === "POST /realms/master/protocol/openid-connect/token" &&
        form.get("password") === "admin"
      )
        return json(200, { access_token: "admin-token" })

      if (url.pathname.startsWith("/admin/realms/app/users")) {
        const answer = administer(users, request, url, text)
        return json(answer.status, answer.body ?? "", answer.headers)
      }

      if (called === "GET /realms/app/.well-known/openid-configuration")
        return json(200, {
          issuer,
          token_endpoint: `${issuer}/protocol/openid-connect/token`,
          authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
        })

      if (called === "POST /realms/app/protocol/openid-connect/token") {
        await settings.slowness
        const refresh = form.get("refresh_token") ?? ""
        const code = form.get("code") ?? ""
        const named = findUser(form.get("username"))
        const user =
          users.get(refreshTokens.get(refresh) ?? codes.get(code) ?? "") ??
          (named?.password === form.get("password") ? named : undefined)
        refreshTokens.delete(refresh)
        codes.delete(code)
        return user
          ? json(200, issue(user, form.get("client_id") ?? "", issuer))
          : json(401, {
              error: "invalid_grant",
              error_description: "Invalid user credentials",
            })
      }

      const back = url.searchParams.get("redirect_uri") ?? ""
      const showForm = () => {
        response.writeHead(200, {
          "Content-Type": "text/html",
          "Set-Cookie": "signing-in=1; Path=/realms/app; HttpOnly; Secure",
        })
        response.end(`<form id="search"><input name="q"></form>
<form id="kc-form-login" method="post" action="${`${issuer}/login${url.search}`.replaceAll("&", "&amp;")}">
<input type="hidden" name="credentialId" value="">
<input name="username" type="text"><input name="password" type="password">
</form>`)
      }
      if (called === "GET /realms/app/protocol/openid-connect/auth")
        return showForm()
      if (called === "POST /realms/app/login") {
        const user = findUser(form.get("username"))
        if (
          !request.headers.cookie?.includes("signing-in=1") ||
          user?.password !== form.get("password")
        )
          return showForm()
        const code = randomUUID()
        codes.set(code, user.id)
        const location = new URL(back)
        location.searchParams.set("code", code)
        response.writeHead(302, { Location: location.href }).end()
        return
      }
      return json(404, {})
    })()
  })
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve)
  })
  const { port } = server.address() as AddressInfo
  return {
    authority: `http://localhost:${port}/realms/app`,
    users,
    settings,
    /** Every token it gave. */
    issued,
    requests,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

export type IdentityServer = Awaited<ReturnType<typeof startIdentityServer>>
