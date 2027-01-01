// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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
import { isLocalKeycloak } from "./keycloak.js"
import { createListPool } from "./pool.js"
import { completeAccount } from "./sites.js"

let identity: IdentityServer
let app: App | undefined
let server: DevServer | undefined

const start = async (session: string, files: Record<string, string> = {}) => {
  app = createApp(
    `const authority = ${JSON.stringify(identity.authority)}\nconst clientId = "web"\n${session}`,
  )
  for (const [file, text] of Object.entries(files)) app.write(file, text)
  server = await startDevServer(app)
  return server
}

beforeEach(async () => {
  identity = await startIdentityServer()
})

afterEach(async () => {
  await server?.close()
  app?.remove()
  identity.close()
})

const names = () => [...identity.users.values()].map(({ email }) => email)

interface Lent {
  name: string
  like: string
  username: string
}

const lend = async ({ post }: DevServer, body = {}) => {
  const reply = await post("/members", body)
  expect(reply.status, reply.text).toBe(200)
  return JSON.parse(reply.text) as Lent
}

const release = ({ post }: DevServer, name: string) =>
  post("/members", { name }, {}, "DELETE")

describe("a named account", () => {
  it("is created in the local Keycloak once, whoever asks first", async () => {
    const dev = await start("export default { authority, clientId }")
    await Promise.all([1, 2, 3].map(() => dev.signIn("member")))
    expect(names()).toEqual(["member@example.test"])
  })

  it("is prepared once, signed in and with Keycloak at hand", async () => {
    const dev = await start(`
      export const calls = (globalThis.prepared = [])
      export default {
        authority, clientId, accounts: { member: {}, admin: { username: "boss" } },
        prepare: async ({ name, id, email, origin, headers, keycloak }) => {
          const { body } = await keycloak("GET", "/users?username=boss")
          calls.push({ name, id, email, origin, headers: await headers(), found: body.length })
        },
      }`)
    await dev.signIn("admin")
    await dev.signIn("admin")
    const { prepared } = globalThis as unknown as { prepared: unknown[] }
    expect(prepared).toEqual([
      {
        name: "admin",
        id: [...identity.users.keys()][0],
        email: "boss@example.test",
        origin: dev.origin,
        headers: { Authorization: expect.stringMatching(/^Bearer /) as string },
        found: 1,
      },
    ])
  })

  it("is prepared again after a failure", async () => {
    const dev = await start(`
      let failures = 1
      export default {
        authority, clientId,
        prepare: () => { if (failures-- > 0) throw new Error("The API is starting") },
      }`)
    const refused = await dev.signIn("member")
    expect(refused.status).toBe(500)
    expect(refused.text).toContain("The API is starting")
    expect((await dev.signIn("member")).status).toBe(200)
  })
})

describe("newMember", () => {
  it("creates an account of its own, and deletes it", async () => {
    const dev = await start("export default { authority, clientId }")
    const [first, second] = await Promise.all([lend(dev), lend(dev)])
    expect(first.name).not.toBe(second.name)
    expect((await dev.signIn(first.name)).status).toBe(200)
    await release(dev, first.name)
    expect(names()).toEqual([second.username])
    expect((await dev.signIn(first.name)).status).toBe(404)
    expect((await release(dev, first.name)).status).toBe(200)
  })

  it("says which account it resembles, and cleans up after it", async () => {
    const dev = await start(`
      globalThis.steps = []
      export default {
        authority, clientId, accounts: { member: {}, editor: {} },
        prepare: ({ like }) => globalThis.steps.push("prepare " + like),
        cleanUp: ({ like, id }) => globalThis.steps.push("clean up " + like + " " + typeof id),
      }`)
    const { name, like } = await lend(dev, { like: "editor" })
    expect(like).toBe("editor")
    await release(dev, name)
    const { steps } = globalThis as unknown as { steps: string[] }
    expect(steps).toEqual(["prepare editor", "clean up editor string"])
    expect(names()).toEqual([])
    expect((await dev.post("/members", { like: "nobody" })).status).toBe(404)
  })

  it("leaves no account behind when it cannot be prepared", async () => {
    const dev = await start(`export default {
      authority, clientId,
      prepare: () => { throw new Error("No such page") },
    }`)
    expect((await dev.post("/members", {})).status).toBe(500)
    expect(names()).toEqual([])
  })

  it("takes an account back when its time is over", async () => {
    const dev = await start(
      "export default { authority, clientId, loanMinutes: 0.002 }",
    )
    await lend(dev)
    expect(names()).toHaveLength(1)
    await vi.waitFor(() => expect(names()).toEqual([]))
  })

  it("borrows from a pool, one at a time", async () => {
    const dev = await start(`export default {
      authority, clientId,
      pool: [{ username: "one", password: "first" }],
    }`)
    const first = await lend(dev)
    expect(first.username).toBe("one")
    const second = lend(dev)
    await release(dev, first.name)
    expect((await second).username).toBe("one")
    expect((await second).name).not.toBe(first.name)
  })

  it("never creates an account outside this machine", async () => {
    expect(isLocalKeycloak("http://id.localhost:8080/realms/app")).toBe(true)
    for (const authority of [
      "https://id.example.test/realms/app",
      "https://localhost.example.test/realms/app",
      "http://192.168.1.4:8080/realms/app",
    ])
      expect(isLocalKeycloak(authority)).toBe(false)
    const dev = await start(
      `export default { authority: "https://id.example.test/realms/app", clientId }`,
    )
    const refused = await dev.post("/members", {})
    expect(refused.status).toBe(500)
    expect(refused.text).toContain("give the site a pool")
  })
})

it("waits for an account of the right kind", async () => {
  const account = { password: "p" }
  const pool = createListPool([
    { ...account, username: "a", like: "member" },
    { ...account, username: "b", like: "admin" },
  ])
  const lent = completeAccount("x", await pool.borrow("admin"))
  let isServed = false
  const next = pool.borrow("admin").then((found) => {
    isServed = true
    return found
  })
  await pool.giveBack(completeAccount("y", await pool.borrow("member")))
  await Promise.resolve()
  expect(isServed).toBe(false)
  await pool.giveBack(lent)
  expect((await next).username).toBe("b")
  await expect(pool.borrow("guest")).rejects.toThrow("no account like guest")
})

describe("the session file", () => {
  it("can describe two sites, each answering for its own accounts", async () => {
    const dev = await start(
      `export default ({ env, origin }) => [
      { authority, clientId, accounts: { staff: {} }, alsoStore: { at: origin, mode: env.MODE_NAME } },
      { authority, clientId: "portal", subdomain: "portal", accounts: { customer: {} }, storage: "local", storagePrefix: "portal." },
    ]`,
      { "web/.env.development": "MODE_NAME=from a file" },
    )
    const staff = JSON.parse((await dev.signIn("staff")).text) as {
      storage: { entries: object }
    }
    expect(staff.storage.entries).toMatchObject({
      at: dev.origin,
      mode: "from a file",
    })

    const portal = `http://portal.localhost:${dev.port}`
    const elsewhere = await dev.signIn("customer")
    expect(elsewhere.status).toBe(421)
    expect(JSON.parse(elsewhere.text)).toMatchObject({ at: portal })
    const headers = { Host: new URL(portal).host, Origin: portal }
    const customer = JSON.parse((await dev.signIn("customer", headers)).text)
    expect(customer).toMatchObject({
      storage: {
        kind: "local",
        entries: {
          [`portal.user:${identity.authority}:portal`]: expect.any(
            String,
          ) as string,
        },
      },
    })
    const crossed = await dev.signIn("customer", { Origin: portal })
    expect(crossed.status).toBe(403)
  })

  it("is read again once it changes, or a file it imports does", async () => {
    const dev = await start(
      `import { accounts } from "./accounts"
      export default { authority, clientId, accounts }`,
      { "e2e/accounts.ts": "export const accounts = { one: {} + }" },
    )
    expect((await dev.signIn("one")).status).toBe(500)
    app?.write("e2e/accounts.ts", "export const accounts = { one: {} }")
    expect((await dev.signIn("one")).status).toBe(200)
    app?.write("e2e/accounts.ts", "export const accounts = { two: {} }")
    expect((await dev.signIn("two")).status).toBe(200)
  })
})
