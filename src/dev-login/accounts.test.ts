// @vitest-environment node
import { request } from "node:http"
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
import { newMember } from "./playwright.js"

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

/** What the session file noted in `globalThis.steps`. */
const stepsNow = () => (globalThis as unknown as { steps: string[] }).steps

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
    expect(stepsNow()).toEqual(["prepare editor", "clean up editor string"])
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
})

describe("a loan of newMember", () => {
  it("starts once the account is prepared", async () => {
    const dev = await start(`export default {
      authority, clientId, loanMinutes: 0.005,
      prepare: () => new Promise((resolve) => setTimeout(resolve, 600)),
    }`)
    const { name } = await lend(dev)
    expect(names()).toHaveLength(1)
    expect((await dev.signIn(name)).status).toBe(200)
    await vi.waitFor(() => expect(names()).toEqual([]))
  })

  it("takes an account back from whoever left while it was prepared", async () => {
    const dev = await start(`
      globalThis.steps = []
      export default {
        authority, clientId,
        prepare: () => {
          globalThis.steps.push("prepare")
          return new Promise((resolve) => setTimeout(resolve, 300))
        },
        cleanUp: () => globalThis.steps.push("clean up"),
      }`)
    const { port } = dev
    const asking = request({
      port,
      method: "POST",
      path: "/dev-login/members",
      headers: { Host: new URL(dev.origin).host, Origin: dev.origin },
    })
    asking.on("error", () => {})
    asking.end("{}")
    await vi.waitFor(() => expect(stepsNow()).toEqual(["prepare"]))
    expect(names()).toHaveLength(1)
    asking.destroy()
    await vi.waitFor(() => expect(names()).toEqual([]))
    expect(stepsNow()).toEqual(["prepare", "clean up"])
  })

  it("keeps an account out of use until its clean-up succeeds", async () => {
    const dev = await start(`
      let failures = 1
      globalThis.steps = []
      export default {
        authority, clientId,
        pool: {
          borrow: () => ({ username: "one", password: "first" }),
          giveBack: ({ username }) => globalThis.steps.push("give back " + username),
        },
        cleanUp: () => {
          globalThis.steps.push("clean up")
          if (failures-- > 0) throw new Error("The API is down")
        },
      }`)
    const { name } = await lend(dev)
    const failed = await release(dev, name)
    expect(failed.status).toBe(500)
    expect(failed.text).toContain("The API is down")
    expect((await dev.signIn(name)).status).toBe(404)
    expect(stepsNow()).toEqual(["clean up"])
    expect((await release(dev, name)).status).toBe(200)
    expect(stepsNow()).toEqual(["clean up", "clean up", "give back one"])
    expect((await release(dev, name)).status).toBe(200)
    expect(stepsNow()).toHaveLength(3)
  })

  it("tries again by itself to give an account back, without cleaning up twice", async () => {
    const dev = await start(`
      let failures = 1
      globalThis.steps = []
      export default {
        authority, clientId, loanMinutes: 0.005,
        pool: {
          borrow: () => ({ username: "one", password: "first" }),
          giveBack: () => {
            globalThis.steps.push("give back")
            if (failures-- > 0) throw new Error("No answer")
          },
        },
        cleanUp: () => globalThis.steps.push("clean up"),
      }`)
    await lend(dev)
    await vi.waitFor(() =>
      expect(stepsNow()).toEqual(["clean up", "give back", "give back"]),
    )
  })

  it("gives the clean-up of a failed preparation another try", async () => {
    const dev = await start(`
      let failures = 1
      export default {
        authority, clientId, loanMinutes: 0.005,
        prepare: () => { throw new Error("No such page") },
        cleanUp: () => { if (failures-- > 0) throw new Error("The API is down") },
      }`)
    const refused = await dev.post("/members", {})
    expect(refused.text).toContain("No such page")
    expect(names()).toHaveLength(1)
    await vi.waitFor(() => expect(names()).toEqual([]))
  })
})

describe("a project's pool", () => {
  it("lends the kind it is asked", async () => {
    const dev = await start(`
      globalThis.steps = []
      export default ({ origin }) => [
        { authority, clientId, accounts: { member: {}, admin: {} } },
        {
          authority, clientId: "portal", subdomain: "portal", accounts: { customer: {} },
          prepare: ({ like }) => globalThis.steps.push("prepare " + like),
          pool: {
            borrow: (like) => {
              globalThis.steps.push("borrow " + like)
              return { username: like + "-1", password: "first" }
            },
            giveBack: ({ username }) => globalThis.steps.push("give back " + username),
          },
        },
      ]`)
    const portal = `http://portal.localhost:${dev.port}`
    const headers = { Host: new URL(portal).host, Origin: portal }
    const asked = await dev.post("/members", { like: "auditor" }, headers)
    const lent = JSON.parse(asked.text) as Lent
    expect(lent).toMatchObject({ like: "auditor", username: "auditor-1" })
    await dev.post("/members", { name: lent.name }, headers, "DELETE")
    expect(stepsNow()).toEqual([
      "borrow auditor",
      "prepare auditor",
      "give back auditor-1",
    ])
    const member = await newMember({ devServer: dev.origin, like: "auditor" })
    expect(member.username).toBe("auditor-1")
    await member.release()

    expect((await dev.signIn("auditor", headers)).status).toBe(404)
    const page = await dev.get("/dev-login", { Host: headers.Host })
    expect(page.text).toContain("customer")
    expect(page.text).not.toContain("auditor")
    const first = await dev.post("/members", {}, headers)
    expect(JSON.parse(first.text)).toMatchObject({ like: "customer" })
    expect((await dev.post("/members", { like: 1 })).status).toBe(400)
  })
})

describe("an account of newMember", () => {
  it("survives a change of the session file and a restart of Vite", async () => {
    const session = `
      export default {
        authority: ${JSON.stringify(identity.authority)}, clientId: "web",
        cleanUp: ({ name }) => globalThis.steps.push("clean up " + name),
      }`
    const dev = await start(`globalThis.steps = []\n${session}`)
    const [first, second] = [await lend(dev), await lend(dev)]
    app?.write("e2e/session.ts", session)
    expect((await dev.signIn(first.name)).status).toBe(200)
    expect((await release(dev, first.name)).status).toBe(200)
    expect(names()).not.toContain(first.username)
    await dev.restart()
    expect((await dev.signIn(second.name)).status).toBe(200)
    expect((await release(dev, second.name)).status).toBe(200)
    expect(names()).not.toContain(second.username)
    expect(stepsNow()).toEqual([
      `clean up ${first.name}`,
      `clean up ${second.name}`,
    ])
  })

  it("marks its accounts with the end of their loan", async () => {
    const dev = await start(
      "export default { authority, clientId, loanMinutes: 5 }",
    )
    const { username } = await lend(dev)
    const { label = "" } = [...identity.users.values()].find(
      (user) => user.username === username,
    )!
    const end = Date.parse(label.replace("dev-login until ", ""))
    expect(Math.abs(end - Date.now() - 5 * 60_000)).toBeLessThan(5000)
  })

  it("deletes what a killed dev server left, by its mark and not by its name", async () => {
    const add = (name: string, label?: string) =>
      identity.users.set(name, {
        id: name,
        username: `${name}@example.test`,
        email: `${name}@example.test`,
        password: "local-password",
        label,
      })
    const minutesAgo = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000).toISOString()
    add("new-member-expired", `dev-login until ${minutesAgo(5)}`)
    add("new-member-on-loan", `dev-login until ${minutesAgo(-5)}`)
    add("new-member-just-over", `dev-login until ${minutesAgo(0.5)}`)
    add("new-member-by-hand")
    add("new-member-labelled", `My password until ${minutesAgo(5)}`)
    add("new-member-garbled", "dev-login until whenever")
    add("someone", `dev-login until ${minutesAgo(5)}`)
    const dev = await start("export default { authority, clientId }")
    await dev.get("/dev-login")
    await vi.waitFor(() =>
      expect([...identity.users.keys()]).not.toContain("new-member-expired"),
    )
    await lend(dev)
    expect([...identity.users.keys()].slice(0, 6)).toEqual([
      "new-member-on-loan",
      "new-member-just-over",
      "new-member-by-hand",
      "new-member-labelled",
      "new-member-garbled",
      "someone",
    ])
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
