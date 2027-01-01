import { chromium } from "@playwright/test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs"
import { createServer as createHttpServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { build, createServer, preview } from "vite"
import { newMember, signInAs } from "../dist/dev-login/index.js"
import { startIdentityServer } from "./dev-login-app/identityServer.ts"

// Runs the built package in the example app: its real dev server and build, and a browser.

const root = join(import.meta.dirname, "dev-login-app")
const out = mkdtempSync(join(tmpdir(), "dev-login-"))

let identity
let dev
let built
let browser
let at
const open = {}

const listen = async (server) => {
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve)
  })
  return server.address().port
}

const newPage = async (options = {}) => {
  const context = await browser.newContext({ baseURL: at.web, ...options })
  return context.newPage()
}

const status = async (page) => {
  const text = page.getByRole("status")
  await text.filter({ hasText: "Signed" }).waitFor()
  return text.textContent()
}

const press = async (page, name, expected) => {
  await page.getByRole("button", { name }).click()
  await page.getByRole("status").filter({ hasText: expected }).waitFor()
}

const MEMBER = "Signed in as member@example.test"

before(async () => {
  identity = await startIdentityServer()
  process.env.VITE_AUTHORITY = identity.authority
  const shared = { root, logLevel: "silent" }
  dev = await createServer({
    ...shared,
    cacheDir: join(out, "cache"),
    server: { port: 0, allowedHosts: true },
  })
  await dev.listen()
  await build({ ...shared, build: { outDir: join(out, "dist") } })
  built = await preview({
    ...shared,
    build: { outDir: join(out, "dist") },
    preview: { port: 0, host: "127.0.0.1" },
  })
  const { port, address, family } = dev.httpServer.address()
  const { port: builtPort } = built.httpServer.address()
  at = {
    web: `http://localhost:${port}`,
    portal: `http://portal.localhost:${port}`,
    account: `http://account.localhost:${port}`,
    rebound: `http://rebound.test:${port}`,
    built: `http://built.localhost:${builtPort}`,
  }
  browser = await chromium.launch({
    // Where Vite listens: `localhost` is an IPv6 address on some machines.
    args: [
      `--host-resolver-rules=MAP rebound.test ${family === "IPv6" ? `[${address}]` : address}, MAP chat.test 127.0.0.1`,
    ],
  })
})

after(async () => {
  await browser?.close()
  await dev?.close()
  await built?.close()
  open.site?.close()
  identity?.close()
  rmSync(out, { recursive: true, force: true })
})

test("a person picks an account on the page, and signs out for good", async () => {
  const page = await newPage()
  await page.goto("/dev-login")
  await page.getByRole("button", { name: "member" }).click()
  assert.equal(await status(page), MEMBER)
  assert.equal(page.url(), `${at.web}/`)
  await press(page, "Sign out", "Signed out")
  await page.reload()
  assert.equal(await status(page), "Signed out")
})

test("an address signs in at once", async () => {
  const page = await newPage()
  await page.goto("/dev-login?as=admin")
  await page.waitForURL(`${at.web}/`)
  assert.equal(await status(page), "Signed in as admin@example.test")
})

test("the page says why it cannot sign in", async () => {
  const page = await newPage()
  await page.goto("/dev-login?as=nobody")
  await page.getByText("No account is named nobody").waitFor()
  for (const user of identity.users.values()) user.password = "changed"
  await page.goto("/dev-login?as=member")
  await page.getByText("Invalid user credentials").waitFor()
  for (const user of identity.users.values()) user.password = "local-password"
})

test("a script signs in before the app's first page, without the page above", async () => {
  const page = await newPage()
  const asked = []
  page.on("request", (request) => asked.push(new URL(request.url()).pathname))
  await signInAs(page, "member")
  assert.deepEqual(asked, ["/dev-login/place", "/dev-login/place"])
  await page.goto("/")
  assert.equal(await status(page), MEMBER)
  await press(page, "Sign out", "Signed out")
  await page.reload()
  assert.equal(await status(page), "Signed out")
})

test("an expired session renews itself, and a new sign-in replaces it", async () => {
  const page = await newPage()
  identity.settings.lifetime = 1
  await signInAs(page, "member")
  identity.settings.lifetime = 300
  await page.waitForTimeout(1500)
  await page.goto("/")
  assert.equal(await status(page), "Signed out")
  await press(page, "Renew", MEMBER)

  identity.settings.lifetime = 1
  await signInAs(page, "member")
  identity.settings.lifetime = 300
  await page.waitForTimeout(1500)
  await signInAs(page, "member")
  await page.goto("/")
  assert.equal(await status(page), MEMBER)
})

test("two sites keep two sessions in one browser", async () => {
  const staff = await newPage()
  const customer = await staff.context().newPage()
  await signInAs(staff, "admin")
  await signInAs(customer, "customer")
  await staff.goto(at.web)
  await customer.goto(at.portal)
  assert.equal(await status(staff), "Signed in as admin@example.test")
  assert.equal(await status(customer), "Signed in as customer@example.test")
  await press(customer, "Sign out", "Signed out")
  await staff.reload()
  assert.equal(await status(staff), "Signed in as admin@example.test")
})

test("two people can use one site in two tabs", async () => {
  const member = await newPage()
  const admin = await member.context().newPage()
  await signInAs(member, "member")
  await signInAs(admin, "admin")
  await member.goto("/")
  await admin.goto("/")
  assert.equal(await status(member), MEMBER)
  assert.equal(await status(admin), "Signed in as admin@example.test")
})

test("the server's own cookie signs in, from a script and from the page", async () => {
  const scripted = await newPage()
  await signInAs(scripted, "visitor")
  await scripted.goto(at.account)
  assert.equal(await status(scripted), "Signed in as visitor@example.test")
  const cookies = await scripted.context().cookies()
  assert.deepEqual(
    cookies.map(({ name, httpOnly, secure }) => ({ name, httpOnly, secure })),
    [{ name: "__Host-session", httpOnly: true, secure: true }],
  )
  await press(scripted, "Sign out", "Signed out")

  const byHand = await newPage()
  await byHand.goto(`${at.account}/dev-login?as=visitor`)
  await byHand.waitForURL(`${at.account}/`)
  assert.equal(await status(byHand), "Signed in as visitor@example.test")
})

test("a session opens at the built app, which has no sign-in of its own", async () => {
  const page = await newPage()
  await signInAs(page, "member", { at: at.built })
  await page.goto(at.built)
  assert.equal(await status(page), MEMBER)
  await signInAs(page, "visitor", { at: at.built })
  const [cookie] = await page.context().cookies(at.built)
  assert.equal(cookie?.name, "__Host-session")
  await assert.rejects(
    signInAs(page, "member", { at: "https://app.example.test" }),
    /not an address of this machine/,
  )
  await assert.rejects(
    signInAs(page, "member", { devServer: at.built }),
    /has no dev sign-in/,
  )
})

test("the built app answers /dev-login like any unknown address, and holds none of it", async () => {
  const ask = async (path, init) => {
    const reply = await fetch(
      new URL(path, `http://127.0.0.1:${new URL(at.built).port}`),
      { headers: { Accept: "text/html" }, ...init },
    )
    return { status: reply.status, text: await reply.text() }
  }
  const unknown = await ask("/no-such-page")
  assert.deepEqual(await ask("/dev-login"), unknown)
  assert.deepEqual(await ask("/dev-login?as=member"), unknown)
  const post = { method: "POST", body: '{"as":"member"}' }
  assert.deepEqual(
    await ask("/dev-login/session", post),
    await ask("/no-such-page/session", post),
  )
  const files = readdirSync(join(out, "dist"), { recursive: true }).filter(
    (file) => /\.\w+$/.test(file),
  )
  assert.ok(files.length >= 2)
  for (const file of files) {
    assert.doesNotMatch(file, /dev-login/)
    assert.doesNotMatch(
      readFileSync(join(out, "dist", file), "utf8"),
      /dev-login|local-password|e2e\/session/,
    )
  }
})

test("a link on another site opens the page, and signs in only once pressed there", async () => {
  const page = await newPage()
  const issued = identity.issued.length
  const open = async (path) => {
    const site = createHttpServer((_, response) => {
      response.writeHead(200, { "Content-Type": "text/html" })
      response.end(`<a href="${at.web}/dev-login${path}">In</a>`)
    })
    await page.goto(`http://chat.localhost:${await listen(site)}`)
    await page.getByRole("link", { name: "In" }).click()
    await page.getByRole("heading", { name: "Sign in as" }).waitFor()
    site.closeAllConnections()
    site.close()
  }
  await open("?as=admin")
  await page.reload()
  await page.getByRole("button", { name: "member" }).waitFor()
  await page.waitForLoadState("networkidle")
  assert.equal(await page.getByRole("status").textContent(), "")
  assert.equal(
    await page.evaluate(() => sessionStorage.length + localStorage.length),
    0,
  )
  assert.equal(identity.issued.length, issued)
  await page.getByRole("button", { name: "member" }).click()
  assert.equal(await status(page), MEMBER)
})

for (const kind of ["prefetch", "prerender"])
  for (const host of ["chat.test", "localhost"])
    test(
      `a page at ${host} cannot sign anyone in by a ${kind}`,
      { timeout: 30_000 },
      async (t) => {
        const target = `${at.web}/dev-login?as=admin`
        const rules = { [kind]: [{ urls: [target], eagerness: "immediate" }] }
        const site = createHttpServer((_, response) => {
          response.writeHead(200, { "Content-Type": "text/html" })
          response.end(
            `<script type="speculationrules">${JSON.stringify(rules)}</script><a href="${target}">In</a>`,
          )
        })
        let noteRequest
        const loadedAhead = new Promise((resolve) => {
          noteRequest = ({ headers }) => {
            if (headers["sec-purpose"]?.includes(kind)) resolve()
          }
        })
        dev.httpServer.on("request", noteRequest)
        t.after(() => {
          dev.httpServer.off("request", noteRequest)
          site.closeAllConnections()
          site.close()
        })
        const page = await newPage()
        const issued = identity.issued.length
        await page.goto(`http://${host}:${await listen(site)}`)
        await loadedAhead
        await page.waitForTimeout(300)

        let noteNavigation
        const leaving = new Promise((_, reject) => {
          noteNavigation = (frame) => {
            if (frame.url() !== target)
              reject(new Error(`The page went on to ${frame.url()} by itself`))
          }
        })
        page.on("framenavigated", noteNavigation)
        const staying = async () => {
          await page.getByRole("link", { name: "In" }).click()
          await page.getByRole("button", { name: "admin" }).waitFor()
          await page.waitForLoadState("networkidle")
          assert.equal(await page.getByRole("status").textContent(), "")
        }
        await Promise.race([leaving, staying()])
        page.off("framenavigated", noteNavigation)
        assert.equal(page.url(), target)
        assert.equal(identity.issued.length, issued)

        await page.goto(target)
        await page.waitForURL(`${at.web}/`)
        assert.equal(await status(page), "Signed in as admin@example.test")
      },
    )

test("another local site cannot obtain a session", async () => {
  open.site = createHttpServer((_, response) => {
    response.writeHead(200, { "Content-Type": "text/html" })
    response.end(
      `<a href="${at.web}/dev-login?as=member">In</a><iframe src="${at.web}/dev-login?as=member"></iframe>`,
    )
  })
  const port = await listen(open.site)
  for (const site of [
    `http://other.localhost:${port}`,
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
  ]) {
    const page = await newPage()
    const before = identity.issued.length
    await page.goto(site)
    const read = await page.evaluate(async (target) => {
      const attempt = (path, init) =>
        fetch(`${target}/dev-login${path}`, init).then(
          (answer) => answer.text(),
          () => "unreadable",
        )
      const body = JSON.stringify({ as: "member" })
      const headers = { "Content-Type": "application/json" }
      return [
        await attempt("/session", { method: "POST", body }),
        await attempt("/session", { method: "POST", body, headers }),
        await attempt("/session", { method: "POST", body, mode: "no-cors" }),
        await attempt("/members", { method: "POST", body }),
        await attempt("?as=member", {}),
        await attempt("?as=member", { mode: "no-cors" }),
      ]
    }, at.web)
    assert.deepEqual(new Set(read), new Set(["unreadable"]))
    await page.getByRole("link", { name: "In" }).click()
    await page.getByRole("button", { name: "member" }).waitFor()
    await page.goto(at.web)
    assert.equal(await status(page), "Signed out")
    assert.equal(identity.issued.length, before)
  }
})

test("a name that points to this machine cannot obtain one either", async () => {
  const page = await newPage()
  const before = identity.issued.length
  await page.goto(`${at.rebound}/dev-login?as=member`)
  await page.getByText("only at the app's own address").waitFor()
  await page.goto(at.rebound)
  const answer = await page.evaluate(async () => {
    const reply = await fetch("/dev-login/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ as: "member" }),
    })
    return { status: reply.status, text: await reply.text() }
  })
  assert.equal(answer.status, 403)
  assert.doesNotMatch(answer.text, /token/)
  assert.equal(identity.issued.length, before)
})

test("an account made for one script is gone once released", async () => {
  const page = await newPage()
  const partner = await newMember({ devServer: at.web })
  await signInAs(page, partner)
  await page.goto("/")
  assert.equal(await status(page), `Signed in as ${partner.email}`)
  assert.ok(identity.users.has([...identity.users.keys()].at(-1)))
  await partner.release()
  assert.ok(
    ![...identity.users.values()].some(({ email }) => email === partner.email),
  )
  const visitor = await newMember({ devServer: at.web, like: "visitor" })
  await signInAs(page, visitor)
  await page.goto(at.account)
  assert.equal(await status(page), `Signed in as ${visitor.email}`)
  await visitor.release()
})

test("an account is still released after Vite restarted", async () => {
  const partner = await newMember({ devServer: at.web })
  const port = dev.httpServer.address().port
  dev.config.server.port = port
  await dev.restart()
  assert.equal(dev.httpServer.address().port, port)
  const page = await newPage()
  await signInAs(page, partner)
  await page.goto("/")
  assert.equal(await status(page), `Signed in as ${partner.email}`)
  await partner.release()
  assert.ok(
    ![...identity.users.values()].some(({ email }) => email === partner.email),
  )
})

test("a journey uses both through Playwright's own test", async () => {
  const output = join(out, "journeys")
  mkdirSync(output)
  const cli = join(root, "../../node_modules/@playwright/test/cli.js")
  const child = spawn(process.execPath, [cli, "test", "-c", "e2e"], {
    cwd: root,
    env: { ...process.env, E2E_BASE_URL: at.web, JOURNEYS_OUTPUT: output },
  })
  let printed = ""
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (text) => {
      printed += text
    })
  const code = await new Promise((resolve) => {
    child.on("exit", resolve)
  })
  assert.equal(code, 0, printed)
  assert.ok(
    ![...identity.users.values()].some(({ email }) =>
      email.startsWith("new-member-"),
    ),
  )
})
