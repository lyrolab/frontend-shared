import { hideFromErrors } from "./hook.js"
import { readJson, send } from "./http.js"
import type { Credentials, OidcSite, Session } from "./types.js"

interface TokenAnswer {
  access_token?: string
  refresh_token?: string
  id_token?: string
  session_state?: string
  token_type?: string
  scope?: string
  expires_in?: number
  error?: string
  error_description?: string
}

/** What `oidc-client-ts` leaves out of the profile it keeps. */
const PROTOCOL_CLAIMS = new Set([
  "nbf",
  "jti",
  "auth_time",
  "nonce",
  "acr",
  "amr",
  "azp",
  "at_hash",
])

const profileOf = (idToken: string | undefined) => {
  const payload = Buffer.from(idToken?.split(".")[1] ?? "", "base64url")
  const claims = (readJson(payload.toString("utf8")) ?? {}) as object
  return Object.fromEntries(
    Object.entries(claims).filter(([claim]) => !PROTOCOL_CLAIMS.has(claim)),
  )
}

const findTokenEndpoint = async (authority: string) => {
  const address = `${authority.replace(/\/$/, "")}/.well-known/openid-configuration`
  const { text } = await send(address)
  const found = readJson(text) as { token_endpoint?: string } | undefined
  if (!found?.token_endpoint)
    throw new Error(`No identity server at ${authority}`)
  return found.token_endpoint
}

/** A new session through a password grant, as `oidc-client-ts` would have stored it. */
export const openOidcSession = async (
  {
    authority,
    clientId,
    scope = "openid profile email",
    storage = "session",
    storagePrefix = "oidc.",
    alsoStore,
  }: OidcSite,
  { username, password }: Credentials,
): Promise<Session> => {
  const { status, text } = await send(await findTokenEndpoint(authority), {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "password",
      client_id: clientId,
      username,
      password,
      scope,
    }),
  })
  const tokens = (readJson(text) ?? {}) as TokenAnswer
  if (!tokens.access_token)
    throw new Error(
      `The identity server refused ${username} for the client ${clientId}: ${tokens.error_description ?? tokens.error ?? status}`,
    )
  hideFromErrors(tokens.access_token, tokens.refresh_token, tokens.id_token)
  return {
    storage: {
      kind: storage,
      entries: {
        ...alsoStore,
        [`${storagePrefix}user:${authority}:${clientId}`]: JSON.stringify({
          id_token: tokens.id_token,
          session_state: tokens.session_state ?? null,
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          token_type: tokens.token_type ?? "Bearer",
          scope: tokens.scope ?? scope,
          profile: profileOf(tokens.id_token),
          ...(tokens.expires_in !== undefined && {
            expires_at: Math.floor(Date.now() / 1000) + tokens.expires_in,
          }),
        }),
      },
    },
    cookies: [],
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  }
}
