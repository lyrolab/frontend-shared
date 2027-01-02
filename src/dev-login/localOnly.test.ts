// @vitest-environment node
import type { Page } from "@playwright/test"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cookieServer } from "../../test/dev-login-app/cookieServer.js"
import {
  createApp,
  startDevServer,
  type App,
  type DevServer,
} from "../../test/dev-login-app/devServer.js"
import {
  startIdentityServer,
  type IdentityServer,
} from "../../test/dev-login-app/identityServer.js"
import type * as http from "./http.js"
import { openSession } from "./openSession.js"
import { newMember, signInAs } from "./playwright.js"
import { completeAccount } from "./sites.js"
import type { Site } from "./types.js"

const HOSTED_ORIGIN = "https://id.example.test"
const HOSTED = `${HOSTED_ORIGIN}/realms/app`
const REFUSAL = `${HOSTED} is not on this machine`

const hosted = vi.hoisted(() => ({ sent: [] as string[], stub: "" }))

// The hosted identity server answers like a local one, so that only the refusal stops a sign-in.
vi.mock("./http.js", async (original) => {
  const real = await original<typeof http>()
  return {
    ...real,
    send: (address: string, options?: Parameters<typeof real.send>[1]) => {
      if (!address.startsWith(HOSTED_ORIGIN)) return real.send(address, options)
      hosted.sent.push(address)
      return real.send(address.replace(HOSTED_ORIGIN, hosted.stub), options)
    },
  }
})

let identity: IdentityServer
let app: App | undefined
let server: DevServer | undefined

const start = async (session: string, authority = HOSTED) => {
  app = createApp(session)
  server = await startDevServer(app, { plugins: [cookieServer(authority)] })
  return server
}

beforeEach(async () => {
  identity = await startIdentityServer()
  hosted.stub = new URL(identity.authority).origin
  hosted.sent.length = 0
})

afterEach(async () => {
  await server?.close()
  app?.remove()
  identity.close()
})

describe("a hosted identity server", () => {
  const OIDC = `authority: "${HOSTED}", clientId: "web"`
  const ADMIN = `keycloakAdmin: { username: "admin", password: "admin" }`
  const HOOKS = `
    prepare: () => globalThis.steps.push("prepare"),
    pool: { borrow: () => globalThis.steps.push("borrow"), giveBack: () => {} }`

  it.each([
    ["tokens", OIDC],
    ["tokens and the administrator's password", `${OIDC}, ${ADMIN}`],
    ["tokens and a pool", `${OIDC}, ${HOOKS}`],
    [
      "a cookie",
      `authority: "${HOSTED}", session: "cookie", signInPath: "/auth/sign-in"`,
    ],
  ])("receives nothing from an app with %s", async (_, site) => {
    const dev = await start(`globalThis.steps = []\nexport default { ${site} }`)
    for (const path of ["/dev-login", "/dev-login?as=member"]) {
      const page = await dev.get(path, { "Sec-Fetch-Site": "none" })
      expect(page.status).toBe(500)
      expect(page.text).toContain(REFUSAL)
      expect(page.text).toContain("at a local Keycloak")
      expect(page.text).not.toContain("<button")
      expect(page.text).not.toMatch(/^signIn\("/m)
    }
    const devServer = dev.origin
    await expect(signInAs({} as Page, "member", { devServer })).rejects.toThrow(
      REFUSAL,
    )
    await expect(newMember({ devServer })).rejects.toThrow(REFUSAL)
    expect(hosted.sent).toEqual([])
    expect(identity.requests).toEqual([])
    expect((globalThis as unknown as { steps: string[] }).steps).toEqual([])
  })

  it("does not keep the app's local one from working", async () => {
    const dev = await start(`export default [
      { ${OIDC} },
      { authority: "${identity.authority}", clientId: "web", accounts: { local: {} } },
    ]`)
    const page = await dev.get("/dev-login")
    expect(page.text).toContain(REFUSAL)
    expect(page.text).toContain('value="local"')
    expect(page.text).not.toContain('value="member"')
    expect((await dev.signIn("local")).status).toBe(200)
    expect(hosted.sent).toEqual([])
  })

  it("receives nothing when a local server leads to it", async () => {
    const local = createServer(({ url }, response) => {
      if (url === "/sign-in")
        response.writeHead(302, { Location: `${HOSTED}?state=secret` }).end()
      else response.end(JSON.stringify({ token_endpoint: HOSTED }))
    })
    await new Promise<void>((resolve) => {
      local.listen(0, "127.0.0.1", resolve)
    })
    const origin = `http://localhost:${(local.address() as AddressInfo).port}`
    const authority = `${origin}/realms/app`
    const sites: Site[] = [
      { authority, clientId: "web" },
      { authority, session: "cookie", signInPath: "/sign-in" },
    ]
    try {
      for (const site of sites) {
        const opening = openSession(site, origin, completeAccount("member"))
        await expect(opening).rejects.toThrow(`${REFUSAL},`)
      }
    } finally {
      local.close()
    }
    expect(hosted.sent).toEqual([])
  })

  it.each([
    "https://localhost.example.test/realms/app",
    "http://localhost@id.example.test/realms/app",
    "http://192.0.2.7:8080/realms/app",
  ])("is known behind %s", async (authority) => {
    const site = { authority, clientId: "web" }
    await expect(
      openSession(site, "http://localhost", completeAccount("member")),
    ).rejects.toThrow("is not on this machine")
  })
})

describe("an identity server of this machine", () => {
  it.each([
    "localhost",
    "127.0.0.1",
    "[::1]",
    "id.localhost",
    "web-worker-1.app.localhost",
  ])("signs in at %s", async (name) => {
    const ipv6 = name === "[::1]" ? await startIdentityServer("::1") : undefined
    const authority = (ipv6 ?? identity).authority.replace("localhost", name)
    try {
      const dev = await start(
        `const authority = "${authority}"
        export default [
          { authority, clientId: "web" },
          { authority, session: "cookie", signInPath: "/auth/sign-in", accounts: { holder: {} } },
        ]`,
        authority,
      )
      const page = await dev.get("/dev-login")
      expect(page.status).toBe(200)
      expect(page.text).toContain('value="member"')
      for (const account of ["member", "holder"]) {
        const session = await dev.signIn(account)
        expect(session.status, session.text).toBe(200)
      }
      const member = await newMember({ devServer: dev.origin })
      expect((await dev.signIn(member.name)).status).toBe(200)
      await member.release()
    } finally {
      ipv6?.close()
    }
  })
})
