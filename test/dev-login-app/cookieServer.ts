import { randomUUID } from "node:crypto"
import type { Plugin } from "vite"

const SESSION = "__Host-session"
const PENDING = "__Host-signing-in"
const ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax"

/** The part of the app that keeps the tokens on its server, and gives the browser a cookie. */
export const cookieServer = (authority: string): Plugin => ({
  name: "example-cookie-server",
  configureServer({ middlewares }) {
    const sessions = new Map<string, string>()
    middlewares.use((request, response, next) => {
      void (async () => {
        const origin = `http://${request.headers.host}`
        const url = new URL(request.url ?? "/", origin)
        const cookies = new Map(
          (request.headers.cookie ?? "")
            .split("; ")
            .map((pair) => pair.split("=", 2) as [string, string]),
        )
        const redirect_uri = `${origin}/auth/callback`
        const redirect = (Location: string, cookie: string[]) =>
          response.writeHead(303, { Location, "Set-Cookie": cookie }).end()

        switch (url.pathname) {
          case "/auth/sign-in": {
            const state = randomUUID()
            const query = new URLSearchParams({
              client_id: "account",
              response_type: "code",
              scope: "openid email",
              redirect_uri,
              state,
            })
            return redirect(
              `${authority}/protocol/openid-connect/auth?${query}`,
              [`${PENDING}=${state}; ${ATTRIBUTES}`],
            )
          }
          case "/auth/callback": {
            const answer = await fetch(
              `${authority}/protocol/openid-connect/token`,
              {
                method: "POST",
                body: new URLSearchParams({
                  grant_type: "authorization_code",
                  client_id: "account",
                  code: url.searchParams.get("code") ?? "",
                  redirect_uri,
                }),
              },
            )
            const { id_token: token = "" } = (await answer.json()) as {
              id_token?: string
            }
            const claims = Buffer.from(
              token.split(".")[1] ?? "e30",
              "base64url",
            )
            const { email } = JSON.parse(claims.toString()) as {
              email?: string
            }
            const id = randomUUID()
            if (email) sessions.set(id, email)
            return redirect("/", [
              `${PENDING}=; Max-Age=0; ${ATTRIBUTES}`,
              ...(email ? [`${SESSION}=${id}; ${ATTRIBUTES}`] : []),
            ])
          }
          case "/auth/sign-out":
            sessions.delete(cookies.get(SESSION) ?? "")
            return response.end()
          case "/me": {
            const email = sessions.get(cookies.get(SESSION) ?? "")
            response.statusCode = email ? 200 : 401
            return response.end(email)
          }
          default:
            return next()
        }
      })()
    })
  },
})
