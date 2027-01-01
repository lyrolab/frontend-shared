// @vitest-environment node
import { request as playwright } from "@playwright/test"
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
import { hideFromErrors, runHook } from "./hook.js"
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
    expect(refused.text).toContain("`prepare` of member failed")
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
    expect(failed.text).toContain(`\`cleanUp\` of ${name} failed`)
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

  it("refuses a sign-in it did not outlast, and waits for it before giving the account back", async () => {
    const dev = await start(`
      globalThis.steps = []
      export default {
        authority, clientId, loanMinutes: 0.005,
        pool: {
          borrow: () => ({ username: "one", password: "local-password" }),
          giveBack: () => globalThis.steps.push("give back"),
        },
        cleanUp: () => globalThis.steps.push("clean up"),
      }`)
    identity.users.set("one", {
      id: "one",
      username: "one",
      email: "one@example.test",
      password: "local-password",
    })
    const { name } = await lend(dev)
    let answer = () => {}
    identity.settings.slowness = new Promise((resolve) => {
      answer = resolve
    })
    const signingIn = dev.signIn(name)
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect((await dev.signIn(name)).status).toBe(404)
    expect(stepsNow()).toEqual([])
    answer()
    const refused = await signingIn
    expect(refused.status).toBe(500)
    expect(refused.text).toContain("no longer on loan")
    expect(identity.issued).toHaveLength(3)
    for (const token of identity.issued)
      expect(refused.text).not.toContain(token)
    await vi.waitFor(() =>
      expect(stepsNow()).toEqual(["clean up", "give back"]),
    )
  })
})

describe("the clean-up of a loan", () => {
  it("is over only once the sign-ins it started are", async () => {
    identity.users.set("one", {
      id: "one",
      username: "one",
      email: "one@example.test",
      password: "local-password",
    })
    const dev = await start(`
      globalThis.steps = []
      export default {
        authority, clientId,
        pool: {
          borrow: () => ({ username: "one", password: "local-password" }),
          giveBack: () => globalThis.steps.push("give back"),
        },
        cleanUp: ({ headers }) => {
          headers().then(() => globalThis.steps.push("signed in"))
          globalThis.steps.push("clean up")
        },
      }`)
    const { name } = await lend(dev)
    identity.settings.slowness = new Promise((resolve) => {
      setTimeout(resolve, 200)
    })
    expect((await release(dev, name)).status).toBe(200)
    expect(stepsNow()).toEqual(["clean up", "signed in", "give back"])
  })
})

describe("the preparation of a loan", () => {
  it("is finished before the clean-up, when the account is released meanwhile", async () => {
    const dev = await start(`
      globalThis.steps = []
      export default {
        authority, clientId,
        prepare: async ({ name }) => {
          globalThis.steps.push(name)
          await new Promise((resolve) => setTimeout(resolve, 300))
          globalThis.steps.push("prepared")
        },
        cleanUp: () => globalThis.steps.push("clean up"),
      }`)
    const asking = dev.post("/members", {})
    await vi.waitFor(() => expect(stepsNow()).toHaveLength(1))
    const [name = ""] = stepsNow()
    expect((await release(dev, name)).status).toBe(200)
    expect((await asking).status).toBe(500)
    expect(stepsNow()).toEqual([name, "prepared", "clean up"])
    expect(names()).toEqual([])
  })

  it("is over only once the sign-ins it started are, whoever waits for them", async () => {
    let answer = () => {}
    identity.settings.slowness = new Promise((resolve) => {
      answer = resolve
    })
    identity.users.set("one", {
      id: "one",
      username: "one",
      email: "one@example.test",
      password: "local-password",
    })
    const dev = await start(`
      globalThis.steps = []
      export default {
        authority, clientId,
        pool: {
          borrow: () => ({ username: "one", password: "local-password" }),
          giveBack: () => globalThis.steps.push("give back"),
        },
        prepare: ({ headers }) => {
          globalThis.signInLater = headers
          return Promise.all([headers(), Promise.reject(new Error("No such page"))])
        },
        cleanUp: () => globalThis.steps.push("clean up"),
      }`)
    const asking = dev.post("/members", {})
    await vi.waitFor(() =>
      expect(identity.requests).toContain(
        "POST /realms/app/protocol/openid-connect/token",
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(stepsNow()).toEqual([])
    answer()
    expect((await asking).text).toContain("`prepare` of new-member-")
    expect(stepsNow()).toEqual(["clean up", "give back"])
    const { signInLater } = globalThis as unknown as {
      signInLater: () => Promise<unknown>
    }
    await expect(signInLater()).rejects.toThrow("no longer on loan")
  })

  it("says why it failed, even when the account cannot be deleted either", async () => {
    const dev = await start(`export default {
      authority, clientId, loanMinutes: 0.005,
      prepare: () => { throw new Error("No such page") },
    }`)
    const { set } = identity.users
    identity.users.set = (id, user) =>
      set.call(identity.users, id, { ...user, isStuck: true })
    const refused = await dev.post("/members", {})
    expect(refused.status).toBe(500)
    expect(refused.text).toContain("`prepare` of new-member-")
    expect(dev.log.join()).toContain("giving it back failed. Trying again")
    for (const user of identity.users.values()) user.isStuck = false
    await vi.waitFor(() => expect(names()).toEqual([]))
  })

  it("has its clean-up tried again when both fail", async () => {
    const dev = await start(`
      let failures = 1
      export default {
        authority, clientId, loanMinutes: 0.005,
        prepare: () => { throw new Error("No such page") },
        cleanUp: () => { if (failures-- > 0) throw new Error("The API is down") },
      }`)
    const refused = await dev.post("/members", {})
    expect(refused.text).toContain("`prepare` of new-member-")
    expect(names()).toHaveLength(1)
    await vi.waitFor(() => expect(names()).toEqual([]))
  })
})

describe("an error of the project", () => {
  /** Calls the API as the account, like a hook does, and fails with the headers it sent. */
  const callApi = async (headers: Record<string, string>) => {
    const api = await playwright.newContext({ extraHTTPHeaders: headers })
    try {
      await api.get(`${new URL(identity.authority).origin}/no-such-page`, {
        failOnStatusCode: true,
      })
    } catch (error) {
      errors.push(String(error))
      throw error
    } finally {
      await api.dispose()
    }
  }
  let errors: string[]

  beforeEach(() => {
    errors = []
    Object.assign(globalThis, { callApi, failing: "" })
  })

  const failWith = (failing: string) => Object.assign(globalThis, { failing })

  const SITE = `
    let token
    const fail = async (step, headers) => {
      token = headers ? await headers() : token
      if (globalThis.failing.split(" ").includes(step)) await globalThis.callApi(token)
    }
    export default async ({ env }) => {
      if (globalThis.failing === "definition") await globalThis.callApi({ Authorization: "Bearer " + env.API_TOKEN })
      return {
        authority, clientId, loanMinutes: 0.005,
        prepare: ({ headers }) => fail("prepare", headers),
        cleanUp: ({ headers }) => fail("cleanUp", headers),
        pool: {
          borrow: async () => {
            await fail("borrow")
            return { username: "member@example.test", password: "local-password" }
          },
          giveBack: () => fail("giveBack"),
        },
      }
    }`

  it("is told by its first line, in the log and in the answer, without the token it quotes", async () => {
    const written: string[] = []
    const spies = [process.stdout, process.stderr].map((stream) =>
      vi.spyOn(stream, "write").mockImplementation((text) => {
        written.push(String(text))
        return true
      }),
    )
    vi.stubEnv("API_TOKEN", "token-of-the-environment")
    const answers: string[] = []
    try {
      const dev = await start(SITE)
      const expectFailure = async (
        asked: ReturnType<DevServer["post"]>,
        what: string,
      ) => {
        const { status, text } = await asked
        answers.push(text)
        expect(status).toBe(500)
        expect(text).toContain(what)
        expect(text).toContain("failed: apiRequestContext.get: 404")
      }
      failWith("prepare")
      await expectFailure(dev.signIn("member"), "`prepare` of member")
      failWith("")
      expect((await dev.signIn("member")).status).toBe(200)
      failWith("borrow")
      await expectFailure(dev.post("/members", {}), "`pool.borrow` of member")
      failWith("prepare cleanUp")
      await expectFailure(dev.post("/members", {}), "`prepare` of new-member-")
      for (const step of ["cleanUp", "giveBack"]) {
        failWith("")
        const { name } = await lend(dev)
        failWith(step)
        const what = step === "cleanUp" ? "`cleanUp`" : "`pool.giveBack`"
        await expectFailure(release(dev, name), `${what} of ${name}`)
        const warning = `${name}: ${step === "cleanUp" ? "its `cleanUp`" : "giving it back"} failed. Trying again soon.`
        const warnings = () => dev.log.filter((line) => line === warning)
        await vi.waitFor(() => expect(warnings().length).toBeGreaterThan(1))
      }
      failWith("definition")
      app?.write("e2e/session.ts", `const authority = ""\n${SITE}`)
      await expectFailure(dev.signIn("member"), "its function")
      failWith("")
    } finally {
      for (const spy of spies) spy.mockRestore()
      vi.unstubAllEnvs()
    }
    const told = [...answers, ...written, ...(server?.log ?? [])].join("\n")
    const tokens = [...identity.issued, "token-of-the-environment"]
    expect(errors.length).toBeGreaterThan(6)
    for (const error of errors)
      expect(tokens.some((token) => error.includes(token))).toBe(true)
    for (const token of tokens) expect(told).not.toContain(token)
    expect(told).not.toMatch(/Bearer|no-such-page/)
  })

  it("is masked where its first line quotes a token", async () => {
    hideFromErrors("issued-token", "issued-token-of-another")
    const told = async (message: string) =>
      runHook("`prepare` of member", () => {
        throw new Error(message)
      }).catch((error: unknown) => String(error))
    for (const [message, shown] of [
      ["No such page\nAuthorization: x", "No such page"],
      ["Refused issued-token-of-another here", "Refused *** here"],
      ["GET /me with bearer other.token", "GET /me with Bearer ***"],
      ['{"Cookie":"session=other"} was refused', '{"Cookie: ***'],
      ["authorization: Basic b3RoZXI=", "authorization: ***"],
      ["Expired: eyJhbGciOi.eyJzdWIi.c2ln, sorry", "Expired: ***, sorry"],
    ] as const)
      expect(await told(message)).toBe(
        `Error: \`prepare\` of member failed: ${shown}`,
      )
  })

  it("is kept whole for the code that runs it", async () => {
    const cause = new Error("No such page")
    const failing = runHook("`prepare` of member", () => Promise.reject(cause))
    await expect(failing).rejects.toMatchObject({ cause })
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

  it("is not another dev server's to release, even in the same process", async () => {
    const dev = await start("export default { authority, clientId }")
    const { name, username } = await lend(dev)
    const other = createApp(
      `export default { authority: ${JSON.stringify(identity.authority)}, clientId: "web" }`,
    )
    const { origin } = dev
    const sameApp = await startDevServer(app!)
    const sameAddress = await startDevServer(other, {}, { origin })
    const headers = { Host: new URL(origin).host, Origin: origin }
    try {
      expect((await sameApp.signIn(name)).status).toBe(404)
      expect((await sameAddress.signIn(name, headers)).status).toBe(404)
      await release(sameApp, name)
      await sameAddress.post("/members", { name }, headers, "DELETE")
      expect(names()).toContain(username)
      expect((await dev.signIn(name)).status).toBe(200)
    } finally {
      await Promise.all([sameApp.close(), sameAddress.close()])
      other.remove()
    }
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

describe("a forgotten account", () => {
  const MINUTE = 60_000
  const DAY = 24 * 60 * MINUTE
  const usernameOf = (digits: string, minutes: number) =>
    `new-member-${digits}-until-${Date.now() + minutes * MINUTE}@example.test`
  const add = (username: string, isStuck = false) => {
    const password = "local-password"
    const user = { id: username, username, email: username, password, isStuck }
    identity.users.set(username, user)
    return username
  }
  const expectDeleted = (username: string) =>
    vi.waitFor(() => expect(names()).not.toContain(username))
  const SITE = "export default { authority, clientId, loanMinutes: 5 }"

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("is known by its username, from the one request that creates it", async () => {
    const dev = await start(SITE)
    const { username } = await lend(dev)
    const end = /^new-member-[0-9a-f]{8}-until-(\d{13})@example\.test$/.exec(
      username,
    )?.[1]
    const expected = Date.now() + 5 * MINUTE + DAY
    expect(Math.abs(Number(end) - expected)).toBeLessThan(5000)
    const changes = identity.requests.filter((called) =>
      /^(?!GET).* \/admin\//.test(called),
    )
    expect(changes).toEqual(["POST /admin/realms/app/users"])
  })

  it("is not one on loan, or whose clean-up is pending, for a whole day", async () => {
    const dev = await start(`
      globalThis.isDown = true
      export default {
        authority, clientId, loanMinutes: 5,
        cleanUp: () => { if (globalThis.isDown) throw new Error("The API is down") },
      }`)
    const [lent, pending] = [await lend(dev), await lend(dev)]
    expect((await release(dev, pending.name)).status).toBe(500)
    vi.setSystemTime(Date.now() + DAY)
    const forgotten = add(usernameOf("0000000a", -1))
    const other = await startDevServer(app!)
    try {
      await other.get("/dev-login")
      await expectDeleted(forgotten)
      expect(names()).toEqual([lent.username, pending.username])
      vi.setSystemTime(Date.now() + 6 * MINUTE)
      const next = add(usernameOf("0000000b", -1))
      await dev.signIn(lent.name)
      await expectDeleted(next)
      expect(names()).toEqual([lent.username, pending.username])
    } finally {
      await other.close()
    }
    Object.assign(globalThis, { isDown: false })
    for (const { name } of [lent, pending])
      expect((await release(dev, name)).status).toBe(200)
    expect(names()).toEqual([])
  })

  it("is deleted, and nothing that resembles it", async () => {
    const over = Date.now() - 5 * MINUTE
    const kept = [
      usernameOf("00000001", 5),
      "new-member-00000002@example.test",
      "new-member-00000003-until-2024@example.test",
      "new-member-00000004-until-@example.test",
      `new-member-00000005-until-0${over}@example.test`,
      `new-member-00000006-until-${over}@example.test.org`,
      `new-member-00000007-until-${over}`,
      `new-member-00000008-after-${over}@example.test`,
      `my-new-member-00000009-until-${over}@example.test`,
      `new-member-jane-until-${over}@example.test`,
      `new-member-000000111-until-${over}@example.test`,
      "someone@example.test",
    ]
    for (const username of kept) add(username)
    const forgotten = add(usernameOf("0000000a", -5))
    const dev = await start(SITE)
    await dev.get("/dev-login")
    await expectDeleted(forgotten)
    expect(names()).toEqual(kept)
  })

  it("is looked for again at a sign-in, for what was not over when the dev server started", async () => {
    const forgotten = add(usernameOf("0000000a", 5))
    const dev = await start(SITE)
    await dev.signIn("member")
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    expect(names()).toContain(forgotten)
    await dev.signIn("member")
    await expectDeleted(forgotten)
  })

  it("does not keep the others when it cannot be deleted, and is reported", async () => {
    const stuck = ["0000000a", "0000000c"].map((digits) =>
      add(usernameOf(digits, -5), true),
    )
    const others = ["0000000b", "0000000d"].map((digits) =>
      add(usernameOf(digits, -5)),
    )
    const dev = await start(SITE)
    await dev.get("/dev-login")
    for (const username of others) await expectDeleted(username)
    expect(names()).toEqual(stuck)
    await vi.waitFor(() => {
      const report = dev.log.find((line) => line.includes("Forgotten accounts"))
      for (const username of stuck) expect(report).toContain(username)
    })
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

  it("is named when it cannot be used", async () => {
    const dev = await start("")
    for (const [text, reason] of [
      ["export default {", ""],
      ["throw new Error('No such variable')", "No such variable"],
      ["export const session = {}", "has no default export"],
      ["export default null", ""],
      ["export default { clientId: 'web' }", "`authority`"],
      [
        "export default ({ env }) => ({ authority: env.NOT_SET + '/realms/app' })",
        "undefined/realms/app is not an address",
      ],
    ] as const) {
      app?.write("e2e/session.ts", `// ${text.length}\n${text}`)
      const reply = await dev.signIn("member")
      expect(reply.status, text).toBe(500)
      const { error } = JSON.parse(reply.text) as { error: string }
      expect(error).toMatch(/^e2e\/session\.ts cannot be used: /)
      expect(error).toContain(reason)
      const headers = { Host: "rebound.test", Origin: "http://rebound.test" }
      expect((await dev.signIn("member", headers)).status).toBe(403)
    }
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
