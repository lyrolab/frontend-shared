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
button { width: 100%; padding: .75rem 1rem; border: 1px solid; border-radius: .5rem; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer }
button:hover, button:focus-visible { outline: 2px solid }
small { display: block; opacity: .7 }
code { overflow-wrap: anywhere }
`

/** Runs in the browser: asks for a session, places it and opens the app. */
const signInScript = (asked?: string) => `
const status = document.querySelector("[role=status]")
const signIn = async (name) => {
  status.textContent = "Signing in as " + name + "…"
  try {
    const answer = await fetch(${JSON.stringify(SESSION_PATH)}, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ as: name }),
    })
    const session = await answer.json()
    if (!answer.ok) throw new Error(session.error)
    const { kind, entries } = session.storage ?? { entries: {} }
    const store = kind === "local" ? localStorage : sessionStorage
    for (const [key, value] of Object.entries(entries)) store.setItem(key, value)
    location.replace(session.home)
  } catch (error) {
    status.textContent = error.message
  }
}
for (const button of document.querySelectorAll("button"))
  button.addEventListener("click", () => signIn(button.value))
${asked === undefined ? "" : `signIn(${JSON.stringify(asked)})`}
`

const forScript = (script: string) => script.replaceAll("<", "\\u003c")

export interface PageContent {
  accounts: Account[]
  /** The accounts of the app's other sites, which sign in at their own address. */
  elsewhere: { name: string; origin: string }[]
  message?: string
  /** The account to sign in with at once. */
  signIn?: string
}

/** The page at `/dev-login`, and the policy that lets nothing but its own script run. */
export const renderPage = ({
  accounts,
  elsewhere,
  message = "",
  signIn,
}: PageContent) => {
  const nonce = randomBytes(16).toString("base64")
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
<p role="status">${escapeHtml(message)}</p>
<ul>
${accounts
  .map(
    ({ name, email }) =>
      `<li><button type="button" value="${escapeHtml(name)}">${escapeHtml(name)} <small>${escapeHtml(email)}</small></button></li>`,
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
<script type="module" nonce="${nonce}">${forScript(signInScript(signIn))}</script>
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
