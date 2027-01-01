import { randomBytes } from "node:crypto"
import { SESSION_PATH, SIGN_IN_PATH } from "./paths.js"
import type { Account } from "./types.js"

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (character) => `&#${String(character.codePointAt(0))};`,
  )

const STYLE = `
:root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif }
body { max-width: 32rem; margin: 15vh auto 0; padding: 0 1rem }
h1 { font-size: 1.25rem }
ul { list-style: none; padding: 0 }
li { margin: .5rem 0 }
a { display: block; padding: .75rem 1rem; border: 1px solid; border-radius: .5rem; color: inherit; text-decoration: none }
a:hover, a:focus-visible { outline: 2px solid }
small { display: block; opacity: .7 }
code { overflow-wrap: anywhere }
`

/** Runs in the browser: asks for a session, places it and opens the app. */
const signInScript = (name: string, home: string) => `
const status = document.querySelector("[role=status]")
try {
  const answer = await fetch(${JSON.stringify(SESSION_PATH)}, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: ${JSON.stringify(JSON.stringify({ as: name }))},
  })
  const session = await answer.json()
  if (!answer.ok) throw new Error(session.error)
  const { kind, entries } = session.storage ?? { entries: {} }
  const store = kind === "local" ? localStorage : sessionStorage
  for (const [key, value] of Object.entries(entries)) store.setItem(key, value)
  location.replace(${JSON.stringify(home)})
} catch (error) {
  status.textContent = error.message
}
`

const forScript = (script: string) => script.replaceAll("<", "\\u003c")

export interface PageContent {
  accounts: Account[]
  /** The accounts of the app's other sites, which sign in at their own address. */
  elsewhere: { name: string; origin: string }[]
  message?: string
  signIn?: { name: string; home: string }
}

/** The page at `/dev-login`, and the policy that lets nothing but its own script run. */
export const renderPage = ({
  accounts,
  elsewhere,
  message = "",
  signIn,
}: PageContent) => {
  const nonce = randomBytes(16).toString("base64")
  const status = signIn ? `Signing in as ${signIn.name}…` : message
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Development sign-in</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1>Sign in as</h1>
<p role="status">${escapeHtml(status)}</p>
<ul>
${accounts
  .map(
    ({ name, email }) =>
      `<li><a href="${SIGN_IN_PATH}?as=${encodeURIComponent(name)}">${escapeHtml(name)} <small>${escapeHtml(email)}</small></a></li>`,
  )
  .join("\n")}
</ul>
${elsewhere
  .map(
    ({ name, origin }) =>
      `<p>${escapeHtml(name)}: <code>${escapeHtml(`${origin}${SIGN_IN_PATH}?as=${encodeURIComponent(name)}`)}</code></p>`,
  )
  .join("\n")}
</main>
${signIn ? `<script type="module" nonce="${nonce}">${forScript(signInScript(signIn.name, signIn.home))}</script>` : ""}
</body>
</html>
`
  return {
    html,
    policy: [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
  }
}
