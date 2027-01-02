/** How someone signs in with the identity server. */
export interface Credentials {
  username: string
  password: string
}

/** Someone the app can be used as. */
export interface Account extends Credentials {
  name: string
  email: string
  /** The named account this one resembles, or the kind a pool was asked for. A named account resembles itself. */
  like: string
}

/** An account as `prepare` and `cleanUp` see it, with what they need to act on it. */
export interface PreparedAccount extends Account {
  /** Its id in the identity server, when this package looked it up there. */
  id?: string
  /** The app's own address. */
  origin: string
  /** Signs in, and gives the headers that make a request to the app's API theirs. */
  headers: () => Promise<Record<string, string>>
  /** Calls Keycloak's admin API, from the realm down: `keycloak("GET", "/users")`. Creates and deletes accounts on this machine alone. */
  keycloak: KeycloakCall
}

export type KeycloakCall = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<KeycloakAnswer>

export interface KeycloakAnswer {
  body: unknown
  location?: string
}

/** Accounts that exist already, which the project lends one at a time. */
export interface Pool {
  /** Resolves once an account is free. `like` is what `newMember` was given: a named account, or a kind only the pool knows. */
  borrow: (like: string) => Promise<Credentials & { email?: string }>
  /** Runs once `cleanUp` succeeded, and again when it fails. */
  giveBack: (account: Account) => unknown
}

/** One site: who can sign in there, and with which identity server. */
interface CommonSite {
  /** The identity server's address, written as the app gives it to its OIDC client. On this machine, unless `hosted` names it. */
  authority: string
  /**
   * The one `authority` allowed on another machine: a realm this project chose for its development
   * accounts. Write it in full, with the reason, and never read it from the environment. Accounts
   * are neither created nor deleted there.
   */
  hosted?: string
  /** The site's subdomain of the dev server's address, for an app with several sites. */
  subdomain?: string
  /** Who can sign in. `member` alone by default. */
  accounts?: Record<
    string,
    (Partial<Credentials> & { email?: string }) | undefined
  >
  /** The page to open once signed in from `/dev-login`. */
  home?: string
  /** Puts an account's data in the app. Runs for each account before its first session, so it must accept to run twice. */
  prepare?: (account: PreparedAccount) => unknown
  /** Removes what `prepare` made for an account of `newMember`. Runs again when it fails, so it must accept to run twice. */
  cleanUp?: (account: PreparedAccount) => unknown
  /** Where `newMember` borrows. Without it, it creates an account in the local Keycloak. */
  pool?: Pool
  /** How long a borrowed or new account may be kept once it is prepared, in minutes: 10 by default. */
  loanMinutes?: number
  /** Keycloak's administrator: `admin` and `admin` by default on this machine, none elsewhere. */
  keycloakAdmin?: Credentials
}

/** A site whose browser code keeps the tokens, with `oidc-client-ts`. */
export interface OidcSite extends CommonSite {
  session?: "oidc"
  clientId: string
  /** `openid profile email` by default. */
  scope?: string
  /** Where the app keeps its session: the tab's session storage by default. */
  storage?: "session" | "local"
  /** The `prefix` of the app's `WebStorageStateStore`: `oidc.` by default. */
  storagePrefix?: string
  /** What else the app keeps beside the session, such as the identity server it chose. */
  alsoStore?: Record<string, string>
}

/** A site whose server keeps the tokens, and gives the browser a cookie. */
export interface CookieSite extends CommonSite {
  session: "cookie"
  /** The app's own address that starts a sign-in, such as `/auth/sign-in`. */
  signInPath: string
}

export type Site = OidcSite | CookieSite

export interface SessionContext {
  /** The dev server's variables, those of its `.env` files included. */
  env: Record<string, string | undefined>
  /** The dev server's address, as a browser writes it. */
  origin: string
}

/** What `e2e/session.ts` exports. */
export type SessionDefinition =
  | Site
  | Site[]
  | ((context: SessionContext) => Site | Site[] | Promise<Site | Site[]>)

/** A session, ready to be placed in a browser. */
export interface Session {
  /** What the app keeps in the browser's storage. */
  storage?: { kind: "session" | "local"; entries: Record<string, string> }
  /** The `Set-Cookie` lines of the app's server. */
  cookies: string[]
  /** What signs a request to the app's API. */
  headers: Record<string, string>
}
