# @lyrolab/frontend-shared

Shared ESLint / Oxlint / Prettier / Oxfmt / TypeScript presets and architecture guidelines for Lyrolab web
frontends. The frontend counterpart to [`@lyrolab/nest-shared`](https://github.com/lyrolab/nest-shared).

## Install

```bash
npm i -D @lyrolab/frontend-shared
```

## Usage

### Auth runtime (`@lyrolab/frontend-shared/auth`)

Install the runtime peers in the consuming application:

```bash
pnpm add @lyrolab/frontend-shared @tanstack/react-router axios oidc-client-ts react
```

Create one user manager from deployment-time OIDC values and inject that same instance into the
provider, route guards, callback handler, and API interceptor. Session storage is the default;
pass `storage: "memory"` for ephemeral sessions or server rendering.

```tsx
import {
  AuthProvider,
  createAuthUserManager,
} from "@lyrolab/frontend-shared/auth"

const userManager = createAuthUserManager({
  authority: runtimeConfig.oidcAuthority,
  clientId: runtimeConfig.oidcClientId,
  redirectUri: `${window.location.origin}/auth/callback`,
  postLogoutRedirectUri: window.location.origin,
})

export function Providers() {
  return (
    <AuthProvider userManager={userManager}>
      <App />
    </AuthProvider>
  )
}
```

Auth is optional until a route opts in. Public pages can call `useCurrentUser()` and show a sign-in
prompt when it returns `null`; protected TanStack routes use the returned function as their
`beforeLoad` hook:

```ts
beforeLoad: requireAuth({ userManager, loginPath: "/sign-in" })
```

Use `createAuthCallbackHandler(userManager)` in the callback route and install the axios request
handler with `api.interceptors.request.use(createAuthInterceptor(userManager))`. The subpath also
exports `login`, `register`, `logout`, and `startAccountAction`; it never logs tokens and stores
OIDC state only in memory or `sessionStorage`.

#### Account actions (Keycloak AIA)

Use the same `UserManager` to request an Application Initiated Action. Keep `redirect_uri` at
the registered OIDC callback; the Account destination belongs in custom state:

```ts
import {
  createAuthCallbackHandler,
  startAccountAction,
} from "@lyrolab/frontend-shared/auth"

await startAccountAction(userManager, "UPDATE_PASSWORD", {
  state: { returnTo: "/account" },
  ui_locales: "fr",
})

const completeCallback = createAuthCallbackHandler(userManager, {
  fallbackPath: "/account",
  navigate: (path, result) => {
    // Pass only this normalized feedback to the Account page through your router.
    router.navigate({
      to: path,
      search: { accountActionStatus: result?.accountActionStatus },
      replace: true,
    })
  },
})
// Call once from the callback route; it also accepts an explicit callback URL.
await completeCallback()
```

The signature is `startAccountAction(userManager, kcAction: string, args?: SigninRedirectArgs):
Promise<void>`. The four T54 actions are `UPDATE_PASSWORD`, `UPDATE_EMAIL`, `CONFIGURE_TOTP`,
and `UPDATE_PROFILE`. Actions must be enabled in the realm; in particular, check `UPDATE_EMAIL`
availability and configuration. Other realm-supported action names may also be supplied.
All caller redirect arguments and extra query parameters are retained, except that the requested
`kc_action` takes precedence. The helper delegates the authorization request, generated state,
nonce and PKCE to `oidc-client-ts`; it never builds an authorization URL or sends admin credentials.

To correlate feedback, the helper stores a private envelope containing the action name and the
original `args.state` in the OIDC transaction store. Use the shared callback helper with this
overload: it unwraps the original state for local `returnTo` navigation and for the returned
`User.state`. Direct `signinRedirectCallback` consumers receive the private envelope as state.
`UserManager` still refreshes, stores and emits the new user/profile through its normal flow.
The envelope is transaction data, not an identity claim or URL state; it must contain only
non-sensitive application navigation data.

`AuthCallbackNavigation.accountActionStatus` is optional and uses the exported
`AccountActionStatus` type: `"success" | "cancelled" | "error"`. The callback captures the URL,
completes `signinRedirectCallback` first, then reads `kc_action_status` in the configured OIDC
response mode. Only a stored AIA transaction can expose feedback. Missing, unknown or duplicate
status parameters and mismatched returned action names produce no feedback. An ordinary login
with injected action parameters produces no feedback either. Keycloak can return `error` with
a valid authorization code when an action is disabled or unsupported. OIDC failures, missing
state and failed code exchanges reject without navigation or action feedback; they are never
converted into a successful action. Handle callback rejection in the application's auth error UI.

Status is UI feedback, not proof of a changed email/password or enabled MFA. Keycloak action
parameters are proprietary and are not signed claims. Verify security requirements through
appropriate identity claims or server-side checks. Forward only normalized status to the Account
page, never the raw callback URL, code, tokens or provider error descriptions.

Compatibility: existing `navigate(path)` callbacks and `login`/`register`/`logout` remain supported.
The old `startAccountAction(config, navigate?): string` overload and `accountActionUrl(config)`
remain available but are deprecated account-console APIs; migrate in-app account pages to the
UserManager overload. This is an additive minor release. Return paths and `fallbackPath` must
start with a single `/` and contain no backslashes, whitespace or control characters. Unsafe
stored return paths use the fallback; an unsafe fallback now throws before callback processing.

References: [Keycloak AIA documentation](https://www.keycloak.org/docs/latest/server_admin/index.html#_application_initiated_actions),
[Keycloak 26.5 error-status handling](https://github.com/keycloak/keycloak/blob/26.5.0/services/src/main/java/org/keycloak/services/managers/AuthenticationManager.java),
and [oidc-client-ts custom state](https://authts.github.io/oidc-client-ts/#custom-state-in-user-object).

### Dev sign-in (`@lyrolab/frontend-shared/dev-login`)

Signs in with a real session and without the form, in the Vite dev server alone. A person opens `/dev-login` and picks an account, or types `/dev-login?as=member` to sign in at once. A script calls `signInAs(page, "member")`.

An app adds three lines. It needs Vite 7 or later:

```ts
// vite.config.ts
import { devLogin } from "@lyrolab/frontend-shared/dev-login"
// plugins: [devLogin(), ...]
```

```ts
// e2e/session.ts, beside or above the front end
export default {
  authority: "http://localhost:8080/realms/app",
  clientId: "app-frontend",
}
```

That is all for an app on `oidc-client-ts` with session storage. `authority` is written as the app gives it to its OIDC client, and that client must allow password grants ("Direct access grants" in Keycloak). `member` is created in the local Keycloak when it does not exist, as `member@example.test` with the password `local-password`.

```ts
import { newMember, signInAs } from "@lyrolab/frontend-shared/dev-login"

await signInAs(page, "member") // the dev server is the page's `baseURL`, or `{ devServer }`
await page.goto("/")

// The built front end has no plugin: the session comes from the dev server and opens there.
await signInAs(page, "member", { at: "http://built.localhost:4173" })

// An account nobody else uses.
const partner = await newMember({ devServer: "http://localhost:5173" })
await signInAs(page, partner)
await partner.release()
```

In a Playwright test, `newMember` is a fixture that releases its accounts when the test ends:

```ts
import {
  expect,
  signInAs,
  test,
} from "@lyrolab/frontend-shared/dev-login/journeys"

test("two people share a list", async ({ page, newMember }) => {
  await signInAs(page, await newMember())
})
```

Each call gives a new session, placed before the app's first page loads. `signInAs` leaves the page empty, at the app's address.

#### `e2e/session.ts`

It exports a site, a list of sites, or a function of `{ env, origin }` that returns them: `env` holds the variables of the dev server and of its `.env` files, `origin` its address. `defineSession` adds the types. The file is read again when it changes; accounts on loan stay on loan.

```ts
import { defineSession } from "@lyrolab/frontend-shared/dev-login"

export default defineSession(({ env, origin }) => [
  {
    authority: `${env.VITE_KEYCLOAK_URL}/realms/app`,
    clientId: "app-frontend",
    accounts: { member: {}, admin: {} },
    prepare: async ({ name, id, headers, keycloak }) => {
      if (name === "admin")
        await keycloak("PUT", `/users/${id}/groups/${env.ADMIN_GROUP_ID}`)
      await fetch(`${origin}/api/onboarding`, {
        method: "POST",
        headers: await headers(),
      })
    },
  },
  {
    // http://portal.<the dev server's address>
    subdomain: "portal",
    authority: `${env.VITE_KEYCLOAK_URL}/realms/customers`,
    clientId: "portal",
    storage: "local",
    storagePrefix: "portal.oidc.",
    accounts: { customer: {} },
  },
])
```

| Option                     | Default                | Purpose                                                                                                                                                                                                       |
| -------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `authority`                | required               | The identity server, on this machine. In a Keycloak, the accounts are created when they are missing. `hosted` allows one elsewhere.                                                                           |
| `hosted`                   | none                   | The one `authority` allowed on another machine: a realm the project chose for its development accounts, written in full with a comment that gives the reason, never read from `env`. Its accounts must exist. |
| `accounts`                 | `{ member: {} }`       | Name to `{ username, email, password }`, each with a default. A name belongs to one site.                                                                                                                     |
| `subdomain`                | none                   | The site's subdomain of the dev server's address.                                                                                                                                                             |
| `home`                     | `/`                    | The page `/dev-login` opens once signed in.                                                                                                                                                                   |
| `prepare(account)`         | none                   | Puts the account's data in the app. Runs before a named account's first session since the dev server started, and for each `newMember`, so it must accept to run twice.                                       |
| `cleanUp(account)`         | none                   | Removes what `prepare` made for an account of `newMember`. The account is given back only once this succeeds: it is tried again until then, so it must accept to run twice.                                   |
| `pool`                     | none                   | `{ borrow(like), giveBack(account) }` of the project's own: `newMember` borrows there instead of creating an account.                                                                                         |
| `loanMinutes`              | `10`                   | When an account of `newMember` is taken back from a script that never released it, counted from the end of `prepare`.                                                                                         |
| `keycloakAdmin`            | `admin` / `admin`      | Keycloak's administrator. The default is for a Keycloak on this machine alone.                                                                                                                                |
| `session`                  | `"oidc"`               | `"cookie"` for an app whose server keeps the session: see below.                                                                                                                                              |
| `clientId`, `scope`        | `openid profile email` | The app's OIDC client and the scope it asks.                                                                                                                                                                  |
| `storage`, `storagePrefix` | `"session"`, `"oidc."` | Where the app's `WebStorageStateStore` keeps the session, and its `prefix`.                                                                                                                                   |
| `alsoStore`                | none                   | Other entries the app expects in that storage.                                                                                                                                                                |

`prepare` and `cleanUp` get the account with its `id` in the local Keycloak, `origin`, `headers()`, which signs in and returns what makes a request to the API theirs, and `keycloak(method, path, body)`, which calls the realm's admin API. In the `hosted` realm, that call needs `keycloakAdmin`, and a `POST` or a `DELETE` only reaches what an existing user has, such as `/users/<id>/logout`. `like` is what `newMember({ like: "admin" })` asked for: a named account, or any kind the site's `pool` knows. A seed command can create the same accounts with `keycloakAdmin(authority).ensureUser({ username, password })`, which returns the id. For a `hosted` realm, whose accounts must exist, it takes `keycloakAdmin(authority, { username, password }, hosted)`.

A dev server that is killed cannot run `cleanUp`. The accounts it created in the local Keycloak carry in their username when another one may delete them: one day and `loanMinutes` after their creation. From then on, any dev server on the same realm deletes them, when it loads the session file, signs someone in or creates an account. A preparation or a failing clean-up has that day to finish.

Nobody signs in with an account whose loan is over, and it is given back only once the sign-ins in progress are finished. A session opened before that lasts as long as the identity server allows: a `pool` that lends the same accounts again can end their sessions in `giveBack`.

Keep the passwords of a `pool` in the environment and read them from `env`: a Vite dev server can serve `e2e/session.ts` itself, to other machines too when it listens on all addresses.

For a session in a cookie, the plugin follows the app's own sign-in over HTTP, fills in the identity server's form and hands the browser the cookies the app's server set, `__Host-` ones included:

```ts
export default defineSession({
  session: "cookie",
  signInPath: "/auth/sign-in",
  authority: "http://localhost:8080/realms/app",
})
```

It reads the form from the page's HTML, so the identity server must not draw it with a script. Chromium takes secure cookies on `http://*.localhost`; WebKit does not.

#### What protects it

- It exists in `vite dev` only. A build and `vite preview` contain no trace of it, nor of `e2e/session.ts`.
- `/dev-login` answers only requests from this machine, addressed exactly to the dev server's own address. A foreign name that points to this machine gets a 403.
- It works with an identity server on this machine (`localhost`, `*.localhost`, `127.0.0.1` or `[::1]`), or with the one the site names in `hosted`: to any other address it sends nothing, and the page and the error name the refused one.
- It gives a session or an account only to a page of that same address. Another site or another local port gets a 403, and cannot show the page in a frame.
- A link on another site, such as a web chat, opens the page with its buttons. It signs nobody in, even with `?as=member`: the person presses a button there. Nor does a page the browser loads ahead. An address the person types or pastes does sign in at once, even one of another site that redirects to `/dev-login?as=member`.
- That address is the one `worker up` gives when it is a local one, or else the one Vite prints. `devLogin({ origin })` names any other.
- Every program on this machine counts as this machine, those in containers included. So does whatever stands in front of the dev server: it must not be reachable from another one. A request that comes from another machine by its `X-Forwarded-For` gets a 403.
- Its answers are never cached, and it logs no token and no password. When a function of `e2e/session.ts` throws, the log and the caller get its name, the account, the class of the error and its HTTP status if it has one. Its message is shown only when this package wrote it, as any other can quote a token: catch the error there to read it whole. A Playwright trace holds the session it used, as it holds every request.

These rules cover the plugin's own address, not the session once the browser has it. Tokens in storage belong to one address, port included, but **browsers share cookies between all ports of a host name**: with an app at `http://localhost:5173`, every other server on `localhost` receives its session cookie, and can replace it. Open an app that keeps its session in a cookie at a local name of its own, such as `http://my-app.localhost:5173`.

### ESLint (`eslint.config.mjs`)

```js
import { lyrolabFrontend } from "@lyrolab/frontend-shared/eslint"

export default lyrolabFrontend({
  dataQueryDirs: ["data/queries"],
  restrictedWrapperImports: [
    { name: "posthog-js", allowedDir: "modules/analytics" },
  ],
  ignores: ["src/routeTree.gen.ts", "src/clients/**"],
  i18n: true,
  storybook: true,
})
```

Options:

| Option                     | Default            | Purpose                                                                                                                   |
| -------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `dataQueryDirs`            | `["data/queries"]` | Dirs where React Query hooks may be imported. These dirs are also the data layer and may not import presentation code.    |
| `restrictedWrapperImports` | `[]`               | Modules confined to one dir (e.g. an analytics client → its wrapper dir).                                                 |
| `maxLinesPerFunction`      | `150`              | Warn threshold for function length. Pass `false` to disable.                                                              |
| `typeChecked`              | `false`            | Enables the type-checked tier (`no-floating-promises`, etc.). Set `tsconfigRootDir` too.                                  |
| `ignores`                  | `[]`               | Extra ignore globs (generated files, build output).                                                                       |
| `i18n`                     | `false`            | `true` or `{ ignoreWords, ignoreFiles }`. Flags literal JSX text (`i18next/no-literal-string`), not attributes.           |
| `storybook`                | `false`            | Storybook recommended rules for `*.stories.@(ts\|tsx)`; relaxes `react/no-multi-comp` and `max-lines-per-function` there. |
| `extend`                   | `[]`               | Extra flat configs appended after the preset.                                                                             |

The preset bundles: `@eslint/js` recommended, `typescript-eslint`, `eslint-plugin-react-hooks`
(rules-of-hooks + exhaustive-deps), `react/no-multi-comp` (one component per file),
`max-lines-per-function` (warn), `@tanstack/eslint-plugin-query`, Prettier, and the architecture
guardrails: React Query and wrapper-only imports are confined to their dirs, and the data layer
may not import the presentation layer (`components/`, `pages/`, `entrypoints/`, `layout/`).
Browser globals are enabled for source files and Node globals for `*.config.*` files.

#### i18n

`i18n: true` reports literal text inside JSX (`<p>Hello</p>`) while leaving attributes
(`className`, `type`, …) alone. Test files (`*.test.*`, `*.spec.*`, `__tests__/`, `__mocks__/`)
and stories are always skipped. Options:

```js
i18n: {
  ignoreWords: ["^©$"], // extra regex sources allowed as literal text
  ignoreFiles: ["src/dev/**"], // extra globs to skip
},
```

#### Storybook

`storybook: true` applies `eslint-plugin-storybook`'s recommended story rules to
`*.stories.ts` / `*.stories.tsx`, and turns off `react/no-multi-comp` and
`max-lines-per-function` in those files so decorators and render helpers can live next to the
stories.

### Oxlint (`oxlint.config.ts`)

The same rules for [Oxlint](https://oxc.rs/docs/guide/usage/linter), with the same options as
the ESLint preset (`extend` becomes `overrides`). Install the optional peer: `pnpm add -D oxlint`
(and `oxlint-tsgolint` for `typeChecked`).

```ts
import { defineConfig } from "oxlint"
import { lyrolabFrontend } from "@lyrolab/frontend-shared/oxlint"

export default defineConfig(
  lyrolabFrontend({
    dataQueryDirs: ["data/queries"],
    ignores: ["src/routeTree.gen.ts", "src/clients/"],
    i18n: true,
    storybook: true,
    overrides: [
      {
        files: ["src/components/ui/**"],
        rules: { "react/no-multi-comp": "off" },
      },
    ],
  }),
)
```

| Option      | Default | Purpose                                                                                           |
| ----------- | ------- | ------------------------------------------------------------------------------------------------- |
| `overrides` | `[]`    | Extra Oxlint overrides appended after the preset's. `excludeFiles` narrows an override's `files`. |
| `orval`     | `false` | One generated client, and fake data in one folder. See [Lint rules](#lint-rules).                 |

The preset turns on Oxlint's `correctness` category and the native ports of the ESLint preset:
`@eslint/js` and `typescript-eslint` recommended (`typeChecked` adds the type-aware rules and
`options.typeAware`), the React hooks and React Compiler rules under `react/*`,
`react/no-multi-comp`, `max-lines-per-function`, and the architecture `no-restricted-imports`
guardrails. `@tanstack/eslint-plugin-query`, `eslint-plugin-i18next` and
`eslint-plugin-storybook` run as Oxlint JS plugins under their usual rule names.

It also loads the `lyrolab` JS plugin, whose `lyrolab/restricted-syntax` rule is ESLint's
`no-restricted-syntax`, which Oxlint does not implement:

```ts
rules: {
  "lyrolab/restricted-syntax": [
    "error",
    { selector: "Literal[value=/\\bAcme\\b/]", message: "Use productName()." },
  ],
},
```

### Requirements and pnpm

Peers, all optional: `eslint` `^9.7`, `prettier` `^3`, `typescript` `>=5.6 <6.1` (the range
supported by `typescript-eslint`) for the ESLint preset, and `oxlint` `>=1.90 <2` for the Oxlint
preset. Every plugin the preset imports is a regular dependency, so it works under
pnpm's strict, non-hoisted layout without extra installs. `npm run test:pnpm` proves it: it packs
the package, installs it into a temporary pnpm project with hoisting disabled, and lints a small
React + TypeScript sample with both presets, the default options and each opt-in.

### Playwright (`playwright.config.ts`)

Install the optional peer in the E2E package: `pnpm add -D @playwright/test`.

```ts
import { defineConfig } from "@playwright/test"
import { lyrolabPlaywright } from "@lyrolab/frontend-shared/playwright"

export default defineConfig(lyrolabPlaywright, {
  testDir: ".",
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000" },
  expect: {
    toHaveScreenshot: {
      ...lyrolabPlaywright.expect?.toHaveScreenshot,
      stylePath: "./screenshot.css",
    },
  },
  projects: [
    { name: "setup", testMatch: /setup\/.*\.setup\.ts/ },
    { name: "chromium", testMatch: /specs\/.*\.spec\.ts/ },
  ],
})
```

`lyrolabPlaywright` is a plain `PlaywrightTestConfig`. `defineConfig` merges top-level keys, `use`
and `expect` one level deep, and `projects` by name, so spread `expect.toHaveScreenshot` when
adding to it. Defaults (`CI` set / unset):

| Setting                   | Default                                                                                                                       |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `forbidOnly`, `retries`   | `true`, `2` / `false`, `0`                                                                                                    |
| `workers`                 | `2` / `4`; lower it to the size of the test account pool                                                                      |
| `reporter`                | `list` + `html` (`open: "never"`), plus `github` on CI                                                                        |
| `updateSnapshots`         | `"none"` / `"default"`                                                                                                        |
| `snapshotPathTemplate`    | `{testDir}/__screenshots__/{testFilePath}/{arg}{ext}` (no platform suffix)                                                    |
| `expect.toHaveScreenshot` | `animations: "disabled"`, `caret: "hide"`, `maxDiffPixels: 100`, `threshold: 0.2`                                             |
| `use`                     | `trace: "on-first-retry"`, `screenshot: "only-on-failure"`, `locale: "en-US"`, `timezoneId: "UTC"`, `serviceWorkers: "block"` |
| `projects`                | `setup` (`*.setup.ts`), `chromium` (Desktop Chrome, 1280x800) depending on `setup`                                            |

See the E2E section of [`GUIDELINES.md`](./GUIDELINES.md#72-end-to-end-e2e) for the conventions.

### API client (`lyro-orval`)

Everything between an app and its API comes from the API's own description, with [Orval](https://orval.dev): the types, the calls, the React Query hooks, and the MSW handlers of the tests. Install the optional peer, in the one version this package is tested with: `pnpm add -D orval@8.57.0`. An app gives the path of its axios instance, and nothing else:

```ts
// orval.config.ts
import { lyrolabOrval } from "@lyrolab/frontend-shared/orval"

export default lyrolabOrval("src/lib/http.ts")
```

```jsonc
// package.json
"scripts": {
  "api:generate": "orval",
  // In CI: fails when the committed client is not the description's.
  "api:check": "lyro-orval check"
}
```

It reads the `openapi.json` committed in the back-end package (`packages/backend`, `apps/backend`, `backend`, `server`…) and writes `src/api/generated`, to commit as it is: a folder per API tag, with its calls, hooks and handlers, and `model/` for the types. It comes formatted, and the [lint rules](#lint-rules) leave it alone. The file of the axios instance exports it by default. Its base address is what comes before the paths of the description.

| Option     | Default                                | Purpose                                                                                           |
| ---------- | -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `input`    | `openapi.json` in the back-end package | Another description.                                                                              |
| `output`   | `src/api/generated`                    | Another folder.                                                                                   |
| `prefix`   | `/api`                                 | What comes before the paths in the addresses the MSW handlers answer, with the origin or without. |
| `override` | none                                   | Orval's own [`override`](https://orval.dev/reference/configuration/output), if needed.            |

The result is a function that gives Orval's configuration. An app with two APIs gives each its name:

```ts
const app = lyrolabOrval("src/lib/http.ts")
const payments = lyrolabOrval("src/lib/paymentsHttp.ts", {
  input: "../payments/openapi.json",
  output: "src/api/payments",
})

export default () => ({ app: app().api, payments: payments().api })
```

`lyro-orval check` generates again and compares with the commit, so that an edited, missing or forgotten file fails. It takes the folders to look at when they are not `src/api/generated`: `lyro-orval check src/api/generated src/api/payments`.

#### Calls

A call and a hook return the answer's data, and a refusal is an `AxiosError` typed by the description. React Query cancels the calls of a screen that goes away.

```ts
const { data: note } = useNotesControllerFind(noteId)
const same = await notesControllerFind(noteId)
```

One call may have its own options, as its last argument or as `request` in a hook's: those of axios, and two more. They never reach another call, even one made at the same time.

```ts
await notesControllerFind(noteId, { identity: null }) // a visitor
useNotesControllerFind(noteId, {
  request: { identity: () => staffToken(), headers: { "X-Shop": shop } },
  query: { queryKey: ["staff", ...getNotesControllerFindQueryKey(noteId)] },
})
await notesControllerRecent({
  validateStatus: (status) => status === 200 || status === 304,
  onResponse: ({ headers }) => keep(headers.etag),
})
```

- `identity` is a token, a function that gets one each time the call leaves, or `null` for nobody. It wins over the axios instance and its interceptors, and starts from no credential of theirs: no `auth`, no `Cookie`. Without it, the instance says who calls.
- React Query keeps one answer per key, and the key is the address. A query with an `identity` therefore needs its own `queryKey`, or it does not compile. Name the person in it, never the token.
- With an identity, a browser sends no cookie to another origin, unless the call says `withCredentials`. A browser always sends the cookies of the page's own origin.

#### Tests

Fake data lives in one folder, `fixtures/`, beside `src/`. A fixture is a function that gives a whole answer, and takes what this test is about:

```ts
// fixtures/note.ts
import type { NoteDto } from "@/api/generated/model"

export const note = (overrides: Partial<NoteDto> = {}): NoteDto => ({
  id: "note-1",
  title: "Buy milk",
  status: "draft",
  ...overrides,
})
```

A test gives it to the handler of the operation, which answers `*/api` and the path of the description. Nobody writes an address, a method or a status:

```tsx
it("says why it could not delete a note", async () => {
  server.use(
    getNotesControllerFindMockHandler(note({ title: "Call the bank" })),
    getNotesControllerRemoveMockHandler(refusal(409, "note_changed")),
  )
  open()
  await user.click(await screen.findByRole("button", { name: "Delete" }))
  expect(
    await screen.findByText("Someone else changed this note."),
  ).toBeVisible()
})
```

`note` and `refusal` are fixtures. A handler also takes a function of the request, which returns the answer. `refusal` says once how the API refuses:

```ts
// fixtures/problem.ts
import { respond } from "@lyrolab/frontend-shared/orval/testing"

export const refusal = (status: number, code: string) =>
  respond(status, problem({ status, code }), {
    headers: { "Content-Type": "application/problem+json" },
  })
```

These helpers come from `@lyrolab/frontend-shared/orval/testing`:

| Helper                         | The handler…                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `respond(404, body?)`          | refuses, or answers with any other status than the usual one. `{ headers }` comes third.                 |
| `return respond(409)()`        | does so from within its function.                                                                        |
| `respondWith(({ request }) =>` | answers with the `Response` that a helper of the project makes.                                          |
| `networkFailure`               | never gets an answer through.                                                                            |
| `nothing`                      | answers a call that has no body, such as a 204.                                                          |
| `withParams({ noteId }, …)`    | is for the calls whose address has these parameters. The others go to the handler given before this one. |

The tests' server checks each answer against the description, with the rules of `lyro-screens`: an answer the API never gives fails the test that gave it. A refusal with a body needs one in the description, and a server error needs no description at all. `respond` sends `application/json`, unless its `headers` say otherwise. An answer that comes after its test ended is not the next test's.

```ts
// test/server.ts
import { checkAnswers } from "@lyrolab/frontend-shared/orval/contract"

afterEach(checkAnswers(server)) // before `server.resetHandlers()`
```

`checkAnswers(server, { contract, prefix })` takes another description, or a list of them, and another prefix than `/api`, with its origin if need be. The preset and `checkAnswers` need the same `prefix`.

#### Lint rules

In the [Oxlint preset](#oxlint-oxlintconfigts):

```ts
lyrolabFrontend({
  orval: { http: "src/lib/http.ts", oldClient: "src/clients/backend-client" },
})
```

| Rule                              | Refuses                                                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------------- |
| `lyrolab/no-handwritten-handlers` | `http` and `HttpResponse` of MSW                                                               |
| `lyrolab/answers-from-fixtures`   | a generated handler without an answer, or with one written on the spot                         |
| `lyrolab/no-mocked-client`        | `vi.mock` of the client, of the axios instance, or of a module that reads the API through them |
| `lyrolab/no-old-client`           | an import of `oldClient`                                                                       |

They see through renamed imports, `import * as`, `import()` and re-exports; `answers-from-fixtures` alone does not follow `import()`. They read what is written in place, not what a variable holds. `fixtures/` is exempt from the first two: the handlers of another company's API are written there. Any other module may still be replaced with `vi.mock`.

| Option      | Default             | Purpose                                                                                                                        |
| ----------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `http`      | none                | The file of the axios instance.                                                                                                |
| `client`    | `src/api/generated` | The generated client, a folder or a package, or a list.                                                                        |
| `oldClient` | none                | The client the project leaves, a folder or a package, or a list.                                                               |
| `fixtures`  | `fixtures`          | The folder of fake data.                                                                                                       |
| `folders`   | every file          | Globs of the files under the first two rules, while a project turns them on bit by bit. The other two always cover every file. |

The `screens.ts` of a feature folder in another package are under those of that package's own configuration: give it the same `orval` option, with the client and the fixtures as paths from there (`../frontend/fixtures`) or as packages.

**A project with a past** starts with the list of what it does today:

```bash
pnpm lyro-orval exceptions  # writes lint-exceptions.json beside package.json, to commit
```

```jsonc
// package.json
"scripts": {
  // In CI: fails when a count went up.
  "lint:exceptions": "lyro-orval exceptions --since origin/main"
}
```

It counts the errors of each file under each rule. The linter accepts that many, no more. It refuses fewer too, and the same command then lowers the list. The command never adds an exception to a list it finds, and removes the file with the last one. One thing may take the place of another: an answer that stays in a file, that of a handler written by hand there that is now generated. A file never gets more exceptions than it had, so a handler that holds several answers is finished by hand.

The script in `package.json` is what says that a project has started: commit it together with the first list. From then on, a commit without a list has no exception, and a new list fails. A project has one list, in the folder Oxlint runs in: the one of the front end's `package.json`. No other is read.

#### Rewriting handlers

`lyro-orval rewrite` turns the handwritten handlers of a project into the generated ones, and the answers written on the spot into fixtures:

```ts
http.get("*/api/notes/:id", () =>
  HttpResponse.json({ id: "1", title: "Call the bank", status: "draft" }),
)
// becomes
getNotesControllerFindMockHandler(note({ id: "1", title: "Call the bank" }))
```

It writes the fixture of a type when there is none, from the first answer that gives every field in full. It never invents a value, and never writes over a file.

```bash
pnpm lyro-orval rewrite --dry-run               # what it would do
pnpm lyro-orval rewrite test/notes.test.tsx     # these files; every file of the project by default
```

It rewrites a handler when a generated one answers the same address, prefix included: a project whose tests mock another prefix than `*/api` says so with the preset's `prefix`. An answer keeps every field that differs from the fixture's, and every value the test names again. The script compiles the result: what no longer does goes back to what it was.

It lists every handler in one of three groups, with its line before the change:

| Group                                                 | The handler…                                                                                                                                                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Done`                                                | is generated, and its file writes no answer for it.                                                                                                                                                      |
| `Generated, with an answer left to move to a fixture` | is generated, and its answer is still in the test, or may be: it lacks a field, has no fixture, or is made elsewhere.                                                                                    |
| `Left as they are`                                    | is as it was: an address held in a variable that is not made of constants only, or that no generated handler has, another status than the description's, headers, or a function that lets calls through. |

Write the fixture an answer lacks, and run the script again: it moves the answer, and lists those that remain. Until then, [the list of lint exceptions](#lint-rules) holds the answers written in a handler: run `lyro-orval exceptions` before the script, and after. An answer that a variable holds is in this command's list only. What the lint rule refuses outside of any handler, such as `const accepted = respond(202, { … })`, comes after the groups, and no handler of that file counts as done. A file that Oxlint cannot read stops the script before it writes anything.

Before running it, move the types the tests use to those of the new client (`@/api/generated/model`): an answer typed by the old client often does not fit the new one. After it, run the tests.

### Screens (`lyro-screens`)

Captures every screen of an app with mocked data, in one command: the real build, in Chromium, its API answered by the MSW handlers the specs already have. It needs no backend, database or identity provider. Agents and designers use it to see the whole app at once, for a UI review, a hill climb or a before/after.

It needs `@playwright/test`, `msw` and `vite` 8 in the app, and Node 22.18 or later. An app that renders on the server needs a client-only build for it: see `app` below.

```jsonc
// package.json
"scripts": { "screens": "lyro-screens" }
```

```bash
pnpm screens                                  # every screen, into .screens/latest (gitignore .screens)
pnpm screens settings today.full              # a section, one scenario, or a whole id
pnpm screens --out /tmp/b --compare /tmp/a    # and which ones look different
pnpm screens --languages en,fr --viewports phone
pnpm screens --themes light,dark              # every screen in both themes
pnpm screens --help
```

Each run writes one PNG per screen (and `.full.png` when a page or sheet is taller than the viewport), contact sheets with a section's screens side by side, `index.html` and `report.json`. In a folder given with `--out`, it first removes the pictures the `report.json` of an earlier run lists there, and no other file.

Three kinds of files describe an app, in `screens/`:

```ts
// screens/screens.config.ts
import { defineScreens, oidcSession } from "@lyrolab/frontend-shared/screens"

export default defineScreens({
  now: "2026-10-30T09:00:00.000Z", // the day the specs' fixtures are from
  timeZone: "Europe/Paris",
  languages: { en: { locale: "en-US" }, fr: { locale: "fr-FR" } },
  themes: { light: { colorScheme: "light" }, dark: { colorScheme: "dark" } },
  api: { prefix: "/api", contract: "../backend/openapi.json" },
  // What signs someone in, in sessionStorage; `sessionStore: "local"` for an app that reads localStorage.
  session: oidcSession({
    authority: "http://keycloak.test/realms/app",
    clientId: "app-frontend",
  }),
  errorComponent: "ErrorState", // or a list
  loadingSelector: ".MuiSkeleton-root", // what else than `aria-busy` means "loading"
  standIns: { "./renderApp": "screens/renderApp.ts" },
})
```

```ts
// screens/setup.ts: the specs' own MSW server, and the app's translations
import { defineSetup } from "@lyrolab/frontend-shared/screens"
import { createI18n } from "@/lib/i18n"
import { server } from "../test/server"

export default defineSetup({
  server,
  translator: (language) => {
    const i18n = createI18n(language)
    return (key, values) => {
      if (!i18n.exists(key)) throw new Error(`No label ${key} in ${language}`)
      return String(i18n.t(key, values))
    }
  },
})
```

```ts
// screens/scenarios/today.ts: one section, one contact sheet
import { sectionsOf } from "@lyrolab/frontend-shared/screens"

export default sectionsOf<"en" | "fr", "phone" | "desktop">()("today", {
  full: {
    path: "/today",
    open: () => serveToday(BUSY_DAY),
    languages: ["en", "fr"],
  },
  "add-menu": { path: "/today", act: ({ tap, t }) => tap(t("today:add")) },
  loading: {
    path: "/today",
    expects: "loading",
    open: () => serveToday(NEVER),
  },
})
```

- `open` serves the scenario's data and may call the specs' helpers. `vitest` and `msw/node` are stood in for, so helpers load outside a test run. When helpers also render the app, map that module in `standIns` to one that calls `openInstead({ path })`: the helper then says which page it opens and stops there.
- `act` brings the loaded page to its state. Name controls with `t`, so a scenario works in every language and breaks when a label goes away. `tap` presses the control with that name; `hold(locator)` is a long press, and `touch` says whether the viewport has one.
- `translator` returns whatever the app names its labels with: the example is i18next, an app with typed messages looks its key up in them. Leave it out when no scenario calls `t`.
- `api.contract` is checked as the page gets its answers: the path and method, the status (exact, then `4XX`, then `default`), and the body against the schema of its content type: that type, or else the narrowest range that covers it, such as `application/*+json`. An answer the document describes without content must be empty. A status the document does not describe is a mismatch, save for a server error. `api.mismatch` says what a mismatch does, `"fail"` or `"report"`. An app that calls two back ends gives a list of files: each call is checked against the one that has its path and method, and two files that describe the same call are an error.
- `themes` says what the system asks for in each theme (`colorScheme`), and what an app with its own switch keeps in `storage` (local storage) to choose it. The first is the default: a scenario is captured in it alone unless it names others, and its name stays out of the picture's: `today.full.phone.en` and `today.full.phone.en.dark`.
- `globals` in the config is what the app reads from `window` as it starts, such as a runtime configuration. The scenarios' own modules see it too.
- `loadingSelector` in the config is a CSS selector for the app's loaders that say nothing of it to a screen reader. `aria-busy="true"` and a `progressbar` without a value count unless they are surely hidden, the bar's animation comes to an end, or it sits still in a `status` or an `alert`: it is then the time a toast has left. Name it here if it is a loader in your app.
- `tolerance` in the config says what `--compare`, and a picture taken again, take for the browser's own noise, `{ levels: 4, pixels: 100 }` by default. A colour may be `levels` apart (out of 255) anywhere, as a blurred layer is from one run to the next. Up to `pixels` pixels of a picture may be blended otherwise along an edge. A stroke that comes or goes, or a line in another colour, is always a change. `{ levels: 0, pixels: 0 }` accepts nothing.
- As they load, the scenarios' modules see a `document` and a `window` that take styles and listeners and hold nothing. A helper that needs more can have it: import a module that sets `globalThis.document`, from jsdom for instance, first in `setup.ts`.
- `vite` in the config carries the plugins or defines the scenarios need to load.
- The app is built once as a single file, in Vite's `screens` mode. In `vite.config.ts`, turn off code splitting by route and the service worker for that mode. Turn off the React Compiler there too: the pictures are the same and the build is many times faster.
- `app` replaces that build: return `{ dist, entry }` for a folder of built files, or `{ origin, close }` for a server. Calls a server makes while it renders are out of the mocks' reach, so give a TanStack Start app its SPA mode.

A run fails when a picture cannot be used: the page is blank, still loading, crashed, shows an error nobody asked for, calls an endpoint without a mock, or its scenario could not reach its state. So does a mock that does not match the OpenAPI document in an app with [feature folders](#feature-folders-lyro-e2e). Other findings are worth a look and never fail it: such a mock in any other app, a page that scrolls sideways, a missing file, a call to another host (always blocked), an error a boundary caught. Neither does coverage, which lists the routes, sheets and components no scenario shows: it says which scenario to write next. A sheet is a component named `…Sheet`, `…Dialog`, `…Modal`, `…Drawer`, `…Menu` or `…Popover`. It counts once it is open: a dialog, an `alertdialog`, a `<dialog open>`, a menu, a popover, what a portal shows, or the links of a `<nav>` that is always there. Mounted closed, it does not.

Good to know when writing scenarios:

- The browser's clock stands still at `now`, so a picture is the same from one run to the next. Timers up to 4.5 s run before the picture; longer ones, such as a toast's, do not.
- A picture is taken again until two in a row are the same, five times at most: `still-busy` says that they never were.
- `Math.random` gives the same numbers on every page, a scroll started from script arrives at once, and the images of a carousel load even out of sight.
- A toast whose bar ends it stays in the picture, its bar full.
- `hold` ends without a click, as a long press does.
- A WebSocket opens and stays silent.
- Handlers answer in one Node process, several screens at a time. A handler that keeps state in its module shares it with the screens captured beside it; one that keeps it in the function that made it does not. `server.use` inside `act` has no effect.
- Coverage and `errorComponent` read React's component names. An `app` of your own keeps them (`keepNames`).

### Feature folders (`lyro-e2e`)

One folder per feature holds what shows that it works: its screens with mocked data, and its journeys through the whole app, with the paid services fake. One command runs both, on a laptop or [every night](#nightly-github-actions).

```bash
pnpm e2e                        # every feature
pnpm e2e notes                  # one or several
pnpm e2e notes --screens        # only its screens; --journeys for only its journeys
pnpm e2e --fresh                # on empty data, when the environment already runs with fakes
pnpm e2e accept <run> [notes]   # makes the new pictures of a nightly the references
pnpm e2e --help
```

A project adds `@lyrolab/worker-env` 2.2 or later and `@playwright/test` 1.56 or later beside this package, and:

```jsonc
// package.json
"scripts": { "e2e": "lyro-e2e" }
```

```ts
// e2e/playwright.config.ts
export { default } from "@lyrolab/frontend-shared/journeys/config"
```

```
e2e/features/notes/
  README.md          how to work on the feature, in a few lines
  screens.ts         its section of the screens
  journeys.spec.ts   its journeys
  pictures/          the references of the journeys' pictures, from the nightly
```

The name of the folder is the name of the feature, and the commands take it whole, capitals included. It can be any name without a comma, save `accept` and `report`.

The `README.md` tells an agent, or a person, what the code does not: how to **reach** the feature (address, account, data), its **traps**, what is **fake** here, and how to **check it for real**.

`screens.ts` is a [scenario file](#screens-lyro-screens) like those of `screens/scenarios/`, which still work beside it. `screens/screens.config.ts` and `screens/setup.ts` stay in the front end.

```ts
// e2e/features/notes/journeys.spec.ts
import {
  expect,
  picture,
  serviceOf,
  signInAs,
  test,
} from "@lyrolab/frontend-shared/journeys"

test("a note is still there after a reload", async ({ page, newMember }) => {
  await signInAs(page, await newMember())
  await page.getByLabel("Note").fill("Buy milk")
  await page.getByRole("button", { name: "Add" }).click()
  await page.reload()
  await expect(page.getByRole("listitem")).toContainText("Buy milk")
  await picture(page, "one-note", { mask: [page.locator("time")] })
})

test(
  "a reminder comes the next day",
  { tag: "@clock" },
  async ({ request }) => {
    const clock = `${serviceOf("backend").url}/test/clock`
    await request.put(clock, { data: { now: "2031-02-03T12:00:00Z" } })
    try {
      // …
    } finally {
      await request.delete(clock)
    }
  },
)
```

- **`picture(page, name, { mask, fullPage })`** saves what the page shows in `e2e/.results/pictures`. Only the nightly compares it with the reference in `pictures/`. A difference is reported and the journey goes on; every other expectation fails it.
- **Tag `@clock` a journey that moves the app's clock**, and put the clock back at its end. These run first, each on an app started for it on empty data, with the real date. The others then share an app started after them.
- **A journey makes the data it needs**, such as an account of its own: others run beside it. In CI, one that fails is tried again, and is reported as such if it then passes. Anything else after a failure, such as `test.skip`, leaves it failed. Only a failure leaves a trace.
- **Every journey that was planned has a result.** One that did not run is a failure, and so is a run whose journeys are all skipped.
- **`page.goto` and `page.reload` wait for the page's scripts**, until none has come for half a second, 30 seconds at most: a new browser has none of the modules of a dev server. What a journey expects then has its usual 10 seconds.
- **`serviceOf(name)`** gives the `origin` and `url` of a service of `worker.config.mjs`. Call it inside a test, a hook or a fixture: Playwright loads the file before the app runs, and a call beside the tests fails. Pages open addresses of the front end, the service named `frontend`.

The screens and the journeys both run even if the first ones fail, and the command ends with 1 if either did, or if the app did not start. It ends with 2 if it was stopped, or could not put the environment back. A changed picture alone does not fail it. `e2e/.results` holds the pictures, traces and logs of the last run, and ignores itself in git.

**Your development environment comes back as it was**: running, stopped with its data, or absent, whether the run passes, fails or is interrupted, even by `kill -9` or a closed terminal. The journeys use `worker up --fakes`, whose data is apart from the development data, which the command never removes. Wait for the line that says the environment is back before you start another command on it.

- It ends with `worker down --fakes`, then `worker up` if development ran before. Neither stops a development that someone else starts meanwhile. During the run, such a start takes the place of the app, and the run fails. One that comes just as the run starts its app is stopped by it, and keeps its data.
- Fakes that ran before stay, unless the last thing the run did was a `@clock` journey: it then removes them, as their date may have moved, and `worker up --fakes` starts new ones.
- It comes back without the variables of the run: those whose name starts with `E2E_`, and those of `E2E_ENV`. It has every other variable of the shell that ran the command.
- If it cannot come back, for instance because another of these variables breaks it, the results are there all the same, and the command gives the line to run. When every process of the run is killed at once, nothing puts it back: `worker up` does.

**Each run starts on empty data**, so new migrations and seeds always apply. A `@clock` journey empties the data of the fakes, yours included. When the environment already runs with fakes, a run without a `@clock` journey uses it as it is, to be quick: add `--fresh` after a new migration.

`e2e/settings.ts` is for a project that differs:

```ts
import type { E2eSettings } from "@lyrolab/frontend-shared/journeys"

const settings: E2eSettings = {
  screens: false, // the app cannot show its screens with fake data: say why
  frontend: "web", // the front end's name in worker.config.mjs
}

export default settings
```

Without `screens: false`, a project that has no screens fails, whichever features it is asked for.

### Prettier (`prettier.config.mjs`)

```js
import config from "@lyrolab/frontend-shared/prettier" with { type: "json" }
export default config
```

### Oxfmt (`oxfmt.config.ts`)

The Prettier preset's style for [Oxfmt](https://oxc.rs/docs/guide/usage/formatter):

```ts
import config from "@lyrolab/frontend-shared/oxfmt"

export default { ...config, ignorePatterns: ["src/routeTree.gen.ts"] }
```

### TypeScript (`tsconfig.json`)

```jsonc
{ "extends": "@lyrolab/frontend-shared/tsconfig" }
```

## Nightly (GitHub Actions)

Runs every [feature folder](#feature-folders-lyro-e2e) of a project at night, on GitHub's machines. A project adds one file:

```yaml
# .github/workflows/nightly.yml
name: Nightly

on:
  schedule:
    - cron: "0 3 * * *" # UTC
  workflow_dispatch:

permissions:
  contents: read

jobs:
  nightly:
    uses: lyrolab/frontend-shared/.github/workflows/reusable-nightly.yml@<release tag>
    secrets:
      E2E_ENV: ${{ secrets.E2E_ENV }}
```

Use the tag of the version the project installs, `v1.11.0` or later: the workflow runs the project's own `lyro-e2e`.

| Input       | Default         | Purpose                                                        |
| ----------- | --------------- | -------------------------------------------------------------- |
| `runner`    | `ubuntu-latest` | The machine of every job. It needs Docker.                     |
| `parts`     | `1`             | How many machines share the journeys, 6 at most.               |
| `minutes`   | `30`            | How long the screens, and each part of the journeys, may take. |
| `directory` | `.`             | Where the project's `package.json` is.                         |

- **Four results**: App, Screens, Journeys and Pictures, each a job of its own. An app that does not start fails App, not Journeys. A changed or new picture fails Pictures alone. What did not run shows as skipped, and so does Pictures when a journey failed, as it may not have reached its own. A part that was stopped, or left nothing, fails all it was there to prove.
- **The report is on the run's page**: what failed by feature, the journeys that passed on the second try, the pictures that changed with a page that shows them old and new, and the commands to run a feature again and to accept the pictures. The logs, the pictures and the traces are kept 7 days.
- **Accept pictures with `pnpm e2e accept <run>`**, then commit them. It needs GitHub's `gh`. The first nightly of a picture lists it as new.
- **The app runs on the machine itself**, and the journeys' browser in the Playwright image of the project's version, so the references do not depend on a machine's fonts.
- **No paid service, and only the secret you give.** The workflow only reads the repository, which can be private and of any owner. It installs with the project's `packageManager` (pnpm), `pnpm-lock.yaml`, and the Node.js version of `.nvmrc` or `package.json`.
- It runs on a schedule or by hand, and skips its jobs on any other event.

### Credentials of the project

A project whose journeys need something of its own, such as the account of a hosted pool, puts it in one secret of its repository, `E2E_ENV`, as the lines of a `.env` file:

```
POOL_URL=https://pool.example.test
POOL_KEY="a key"
```

The app and the journeys find them as variables. The file of the nightly is the same with or without the secret: one that is absent or empty changes nothing.

- **Put credentials only in it, never ordinary settings** such as `LOCALE=en` or `PORT=3000`. Each value is replaced by `***` everywhere in the report, and refused in the name of a picture, however short it is.
- Only the step that runs the app and the journeys has them: not the installation, the screens, the uploads or the report.
- The lines are read as data, and no shell runs them. GitHub hides each value in the log, from before any code or script of the project runs.
- **No file the nightly publishes has a value in clear.** It publishes the results, the logs of the app, and the pictures of broken screens and of changes. The texts show `***` in place of each value, also where it is escaped for JSON or an address. As for the names of files, `picture` refuses a name, or a feature, with a value in it, and the log of a service with such a name gets a number instead.
- With `E2E_ENV`, it publishes **no trace**, as these hold what a journey typed and sent: run the feature on a laptop to get one. Playwright's own report and its `error-context.md` files are never published.
- A picture shows what the page shows: mask a value in it with `picture`'s `mask`. Give accounts made for tests, and no key of a paid service.

## Private names (GitHub Actions)

Public repositories do not name private projects. The reusable workflow
`reusable-private-names.yml` searches for the names in the `PRIVATE_NAMES` secret, which holds one
name or email address per line. A name may contain a slash, such as `owner/name`. It reads:

- every tracked file and every path;
- the title of the pull request;
- the commits of the pull request, or those of the push: the name and email of the author and of the
  committer, and the message.

```yaml
name: Private names
run-name: Private names

on:
  push:
    branches: [main]
  pull_request:
    types: [opened, reopened, synchronize, edited]

permissions:
  contents: read

jobs:
  private-names:
    uses: lyrolab/frontend-shared/.github/workflows/reusable-private-names.yml@main
    secrets:
      PRIVATE_NAMES: ${{ secrets.PRIVATE_NAMES }}
```

One list works in every repository, as each may use its own name. A product whose repository has
another name gives the product's name in `allowed-names`, one per line:

```yaml
jobs:
  private-names:
    uses: lyrolab/frontend-shared/.github/workflows/reusable-private-names.yml@main
    with:
      allowed-names: acme
    secrets:
      PRIVATE_NAMES: ${{ secrets.PRIVATE_NAMES }}
```

- **A repository's own name is allowed there**, in any case, in `owner/name` and as a package scope:
  `acme`, `Acme` and `@acme/ui` in the repository `acme`. Part of a repository's name is not: the
  repository `acme-web` needs `allowed-names: acme` to write `acme` alone.
- **An allowed name covers only itself.** Where `acme` is allowed, the listed names `acme/other` and
  `someone@acme.example` are still found, and so is a listed name right beside it.
- **`allowed-names` is not secret.** It shows in the workflow file and in the log.
- **Whole words, any case.** Anything that is not a letter separates words, and so does a capital
  in an identifier: the name `acme` is found in `com.example.acme`, `acme-web`, `acme2` and
  `AcmeWidget`, not in `acmeist`.
- **The output never contains a name.** It gives the path and line of a match, or the number of the
  file when its path is what matches. To find file number 12, check out the searched commit
  (`refs/pull/<number>/merge` for a pull request) and run `git ls-files | sed -n 12p`. For a commit,
  it gives the hash and the field or the line of the message: amend or rebase to change it.
- **The event gives the commits to check**: from the base to the head of the pull request, or from
  the commit before the push to the one after it, wherever the branches are when the check runs. A
  new or rewritten branch is checked from the default branch, and a new or rewritten default branch
  from its first commit. The check fails with `INCOMPLETE_EVENT` when the event lacks them. Events
  other than a pull request or a push have no commits to check, only files.
- **The whole history is needed.** The workflow fetches it without the contents of old files. In a
  shallow checkout, the script fails with `INCOMPLETE_HISTORY` rather than skip a commit.
- **Nothing from the pull request runs.** Its files and commits are read as UTF-8 text by the script
  on `main`.
- **Without the secret, the check passes with a warning** that nothing was checked. GitHub gives no secret to pull requests from
  forks or Dependabot; the run on `main` checks them after the merge.

## Guidelines

The full architecture guidelines ship in [`GUIDELINES.md`](./GUIDELINES.md) and are readable from
`node_modules/@lyrolab/frontend-shared/GUIDELINES.md` (also exported as
`@lyrolab/frontend-shared/guidelines`).

## Releasing

Automated via semantic-release on push to `main` (conventional commits, npm Trusted Publishing
via OIDC). No manual version bumps — the `version` field stays `0.0.0-semantically-released`.
