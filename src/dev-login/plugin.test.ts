// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs"
import { networkInterfaces } from "node:os"
import { join } from "node:path"
import { build } from "vite"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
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
import { send, type Reply } from "./http.js"
import { devLogin } from "./plugin.js"

let identity: IdentityServer
let app: App
let server: DevServer

beforeAll(async () => {
  identity = await startIdentityServer()
  app = createApp(`export default {
    authority: "${identity.authority}",
    clientId: "web",
    accounts: { member: {}, admin: {} },
  }`)
  server = await startDevServer(app)
})

afterAll(async () => {
  await server.close()
  identity.close()
  app.remove()
})

const sessionOf = ({ text }: Reply) => {
  const { storage } = JSON.parse(text) as {
    storage: { kind: string; entries: Record<string, string> }
  }
  const [[key = "", value = ""] = []] = Object.entries(storage.entries)
  return { key, user: JSON.parse(value) as { access_token: string } }
}

/** What the page's script ends with when the address names an account. */
const SIGNS_IN_AT_ONCE = /^signIn\("/m

const expectRefusal = (reply: Reply, status = 403) => {
  expect(reply.status).toBe(status)
  expect(reply.cookies).toEqual([])
  for (const token of identity.issued) expect(reply.text).not.toContain(token)
}

describe("a request from the app's own address", () => {
  it("gets the page with its accounts", async () => {
    const page = await server.get("/dev-login")
    expect(page.status).toBe(200)
    expect(page.text).toContain('value="member"')
    expect(page.text).toContain('value="admin"')
    expect(page.text).not.toMatch(SIGNS_IN_AT_ONCE)
  })

  it("is signed in at once when it names an account", async () => {
    for (const headers of [
      { "Sec-Fetch-Site": "none" },
      { "Sec-Fetch-Site": "same-origin" },
    ])
      expect((await server.get("/dev-login?as=member", headers)).text).toMatch(
        SIGNS_IN_AT_ONCE,
      )
  })

  it("gets a new session each time", async () => {
    const first = sessionOf(await server.signIn("member"))
    const second = sessionOf(await server.signIn("member"))
    expect(first.key).toBe(`oidc.user:${identity.authority}:web`)
    expect(second.user.access_token).not.toBe(first.user.access_token)
  })

  it("leaves every other address to the app", async () => {
    for (const path of ["/", "/dev-login-help", "/today?to=/dev-login"])
      expect((await server.get(path, { Accept: "text/html" })).text).toContain(
        "<title>App</title>",
      )
  })

  it("is told that an account does not exist", async () => {
    expectRefusal(await server.signIn("nobody"), 404)
    const page = await server.get("/dev-login?as=%3Cscript%3Enobody", {
      "Sec-Fetch-Site": "none",
    })
    expect(page.status).toBe(404)
    expect(page.text).toContain("No account is named &#60;script&#62;nobody")
  })
})

describe("a request to another address", () => {
  const hosts = (port: number) => [
    "rebound.test",
    `rebound.test:${port}`,
    `localhost.rebound.test:${port}`,
    `localhost:${port}.rebound.test`,
    `localhost:${port}@rebound.test`,
    `other.localhost:${port}`,
    `127.0.0.1:${port}`,
    `[::1]:${port}`,
    `localhost.:${port}`,
    `localhost:${port + 1}`,
    "localhost",
  ]

  it("gets nothing, even when its name points to this machine", async () => {
    for (const Host of hosts(server.port)) {
      // A page of a rebound name is of the same origin as the address it asks.
      const Origin = `http://${Host}`
      expectRefusal(await server.signIn("member", { Host, Origin }))
      expectRefusal(await server.signIn("member", { Host }))
      expectRefusal(await server.get("/dev-login", { Host }))
      expectRefusal(await server.post("/members", {}, { Host, Origin }))
    }
  })

  it("is not believed about the address a proxy saw", async () => {
    const { host } = new URL(server.origin)
    expectRefusal(
      await server.signIn("member", {
        Host: "rebound.test",
        "X-Forwarded-Host": host,
        Forwarded: `host="${host}"`,
      }),
    )
  })
})

describe("a request from another site", () => {
  it("gets nothing, and no permission to read the refusal", async () => {
    for (const Origin of [
      "http://rebound.test",
      `http://other.localhost:${server.port}`,
      `http://localhost:${server.port + 1}`,
      `https://localhost:${server.port}`,
      `http://127.0.0.1:${server.port}`,
      "null",
    ])
      for (const reply of [
        await server.signIn("member", { Origin }),
        await server.post("/members", {}, { Origin }),
        await server.get("/dev-login?as=member", { Origin }),
      ]) {
        expectRefusal(reply)
        expect(reply.headers).not.toHaveProperty("access-control-allow-origin")
      }
  })

  const link = {
    "Sec-Fetch-Site": "cross-site",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Dest": "document",
  }

  it("gets the plain page by a link, whatever account the link names", async () => {
    const before = identity.issued.length
    for (const headers of [
      link,
      { ...link, "Sec-Fetch-Site": "same-site" },
      // At an address the browser does not trust, it says nothing of who asks.
      {},
    ])
      for (const as of ["member", "nobody"]) {
        const page = await server.get(`/dev-login?as=${as}`, headers)
        expect(page.status).toBe(200)
        expect(page.text).toContain('value="member"')
        expect(page.text).not.toMatch(SIGNS_IN_AT_ONCE)
        expect(page.text).not.toContain("nobody")
        expect(page.headers["cache-control"]).toBe("no-store")
        expect(page.headers["x-frame-options"]).toBe("DENY")
        expect(page.headers["cross-origin-opener-policy"]).toBe("same-origin")
      }
    expect(identity.issued).toHaveLength(before)
  })

  it("gets nothing by a link to anything else, or to another address", async () => {
    for (const path of ["/session?as=member", "/members", "/session/"])
      expectRefusal(await server.get(`/dev-login${path}`, link))
    expectRefusal(await server.signIn("member", link))
    expectRefusal(await server.post("/members", {}, link))
    expectRefusal(await server.post("", {}, link))
    expectRefusal(
      await server.get("/dev-login", { ...link, Host: "rebound.test" }),
    )
    expectRefusal(
      await server.get("/dev-login", { ...link, Origin: "http://other.test" }),
    )
  })

  it("gets nothing by a frame, a script or an image", async () => {
    for (const site of ["same-site", "cross-site"])
      for (const headers of [
        { "Sec-Fetch-Dest": "document" },
        { "Sec-Fetch-Mode": "navigate" },
        { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe" },
        { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "object" },
        { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "document" },
        { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "script" },
        { "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" },
      ])
        expectRefusal(
          await server.get("/dev-login?as=member", {
            ...(headers as Record<string, string>),
            "Sec-Fetch-Site": site,
          }),
        )
    const page = await server.get("/dev-login", { "Sec-Fetch-Site": "none" })
    expect(page.status).toBe(200)
    expect(page.headers["x-frame-options"]).toBe("DENY")
    expect(page.headers["content-security-policy"]).toContain(
      "frame-ancestors 'none'",
    )
  })

  it("cannot have the page loaded ahead, which would look like the person's own request", async () => {
    for (const purpose of ["prefetch", "prefetch;prerender", "anything"])
      for (const site of ["none", "same-origin", "cross-site"]) {
        const ahead = {
          ...link,
          "Sec-Fetch-Site": site,
          "Sec-Purpose": purpose,
        }
        expectRefusal(await server.get("/dev-login?as=member", ahead))
        expectRefusal(await server.get("/dev-login", ahead))
      }
  })

  it("gets no session without saying where it comes from", async () => {
    expectRefusal(
      await send(`${server.origin}/dev-login/session`, {
        method: "POST",
        body: JSON.stringify({ as: "member" }),
      }),
    )
  })
})

it("answers no other machine, whatever address it gives", async ({ skip }) => {
  const network = Object.values(networkInterfaces())
    .flat()
    .find((found) => found?.family === "IPv4" && !found.internal)
  if (!network) return skip()
  const open = await startDevServer(app, { server: { host: "0.0.0.0" } })
  const address = `http://${network.address}:${open.port}/dev-login/session`
  const headers = {
    Host: `localhost:${open.port}`,
    Origin: `http://localhost:${open.port}`,
  }
  const body = JSON.stringify({ as: "member" })
  const reply = await send(address, { method: "POST", headers, body })
  expectRefusal(reply)
  expect(reply.text).toContain("only the machine it runs on")
  expect((await open.signIn("member")).status).toBe(200)
  await open.close()
})

it("answers no other machine through a proxy, and reads no file for it", async () => {
  const other = createApp(`
    globalThis.reads = (globalThis.reads ?? 0) + 1
    export default { authority: "${identity.authority}", clientId: "web" }`)
  const fronted = await startDevServer(other)
  const reads = () => (globalThis as unknown as { reads?: number }).reads
  try {
    for (const forwarded of [
      "192.0.2.7",
      "192.0.2.7, 127.0.0.1",
      "127.0.0.1, 192.0.2.7",
      "127.0.0.1,2001:db8::1",
      "[2001:db8::1]:4711",
      "::ffff:192.0.2.7",
      "unknown",
    ]) {
      const headers = { "X-Forwarded-For": forwarded }
      const reply = await fronted.signIn("member", headers)
      expectRefusal(reply)
      expect(reply.text).toContain("only the machine it runs on")
      expectRefusal(await fronted.get("/dev-login", headers))
    }
    expect(reads()).toBeUndefined()
    for (const forwarded of [
      "127.0.0.1",
      "::1, ::ffff:127.0.0.1",
      "[::1]:4711, 127.0.0.1:4712",
    ])
      expect(
        (await fronted.signIn("member", { "X-Forwarded-For": forwarded }))
          .status,
      ).toBe(200)
    expect(reads()).toBe(1)
  } finally {
    await fronted.close()
    other.remove()
  }
})

it("never lets an answer be kept", async () => {
  for (const reply of [
    await server.get("/dev-login"),
    await server.get("/dev-login?as=nobody"),
    await server.get("/dev-login", { Host: "rebound.test" }),
    await server.get("/dev-login/unknown"),
    await server.signIn("member"),
    await server.signIn("nobody"),
  ])
    expect(reply.headers["cache-control"]).toBe("no-store")
})

it("logs no token and no password", async () => {
  const written: string[] = []
  const spies = [process.stdout, process.stderr].map((stream) =>
    vi.spyOn(stream, "write").mockImplementation((text) => {
      written.push(String(text))
      return true
    }),
  )
  try {
    await server.signIn("admin")
    await server.get("/dev-login?as=admin")
    const lent = await server.post("/members", {})
    const { name } = JSON.parse(lent.text) as { name: string }
    await server.signIn(name)
    await server.post("/members", { name }, {}, "DELETE")
    for (const user of identity.users.values()) user.password = "changed"
    const refused = await server.signIn("admin")
    expect(refused.status).toBe(500)
    expect(refused.text).toContain("Invalid user credentials")
    expect(refused.text).not.toContain("local-password")
  } finally {
    for (const user of identity.users.values()) user.password = "local-password"
    for (const spy of spies) spy.mockRestore()
  }
  const all = [...written, ...server.log].join("\n")
  expect(identity.issued.length).toBeGreaterThan(0)
  for (const secret of [...identity.issued, "local-password"])
    expect(all).not.toContain(secret)
})

it("leaves nothing in a build, in any mode", async () => {
  for (const mode of ["production", "development"]) {
    const outDir = join(app.folder, mode)
    await build({
      root: app.root,
      mode,
      configFile: false,
      logLevel: "silent",
      plugins: [devLogin()],
      build: { outDir, sourcemap: true, minify: false },
    })
    const files = readdirSync(outDir, { recursive: true, encoding: "utf8" })
    expect(files).toContain("index.html")
    expect(files.filter((file) => file.includes("dev-login"))).toEqual([])
    for (const file of files.filter((name) => /\.\w+$/.test(name)))
      expect(readFileSync(join(outDir, file), "utf8")).not.toMatch(
        /dev-login|local-password/,
      )
  }
})

describe("the address it answers", () => {
  const runtime = (port: number, status: string) =>
    JSON.stringify({
      status,
      services: {
        api: { privatePort: 1, origin: "http://127.0.0.1:2" },
        web: { privatePort: port, origin: "http://env.app.localhost:4321" },
      },
    })
  const worker = {
    Host: "env.app.localhost:4321",
    Origin: "http://env.app.localhost:4321",
  }

  it("is the one `worker up` gave, and no longer its own", async () => {
    app.write(".worker/runtime.json", runtime(server.port, "running"))
    expect((await server.signIn("member", worker)).status).toBe(200)
    expectRefusal(await server.signIn("member"))
    app.write(".worker/runtime.json", runtime(server.port, "stopped"))
    expectRefusal(await server.signIn("member", worker))
    expect((await server.signIn("member")).status).toBe(200)
  })

  it("is its own when that file is malformed, or names another machine", async () => {
    const naming = (origin: unknown) =>
      JSON.stringify({
        status: "running",
        services: { web: { privatePort: server.port, origin } },
      })
    for (const text of [
      "",
      "{",
      "null",
      "[]",
      '{"status":"running"}',
      '{"status":"running","services":{"web":null}}',
      naming(undefined),
      naming(5),
      naming("app"),
      naming("file://localhost/app"),
      naming("http://app.test:4321"),
      naming("http://192.0.2.7:4321"),
      naming("http://localhost.app.test"),
    ]) {
      app.write(".worker/runtime.json", text)
      expect((await server.signIn("member")).status, text).toBe(200)
      for (const host of ["app.test:4321", "192.0.2.7:4321"])
        expectRefusal(
          await server.signIn("member", {
            Host: host,
            Origin: `http://${host}`,
          }),
        )
    }
    app.write(".worker/runtime.json", "{}")
  })

  it("is the one of the `origin` option", async () => {
    const origin = "https://app.test:1443"
    const fronted = await startDevServer(app, {}, { origin })
    const headers = { Host: "app.test:1443", Origin: origin }
    expect((await fronted.signIn("member", headers)).status).toBe(200)
    expectRefusal(await fronted.signIn("member"))
    await fronted.close()
  })
})
