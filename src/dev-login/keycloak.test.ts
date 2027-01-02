// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import type * as http from "./http.js"
import { keycloakAdmin } from "./keycloak.js"
import { describeAccount } from "./openSession.js"
import { resolveSites } from "./sites.js"

const sent = vi.hoisted((): string[] => [])

// Nothing of these tests leaves the process.
vi.mock("./http.js", async (original) => ({
  ...(await original<typeof http>()),
  send: (address: string, { method = "GET" } = {}) => {
    sent.push(`${method} ${address}`)
    const isToken = address.endsWith("/token")
    return Promise.resolve({
      status: 200,
      headers: { location: `${address}/1` },
      cookies: [],
      text: isToken ? '{"access_token":"admin-token"}' : "[]",
    })
  },
}))

beforeEach(() => {
  sent.length = 0
})

const HOSTED = "https://id.example.test/realms/app"
const ADMIN = { username: "operator", password: "operator-password" }
const someone = { username: "someone", password: "password" }

const callOfPrepare = (keycloakAdminOfSite?: typeof ADMIN) => {
  const [place] = resolveSites(
    {
      authority: HOSTED,
      hosted: HOSTED,
      clientId: "web",
      keycloakAdmin: keycloakAdminOfSite,
    },
    "http://localhost:5173",
  )
  return describeAccount(place!, place!.named[0]!).keycloak
}

describe("a Keycloak on another machine", () => {
  it("receives nothing unless it is named, whoever its administrator is", async () => {
    for (const hosted of [undefined, `${HOSTED}-2`]) {
      const admin = keycloakAdmin(HOSTED, ADMIN, hosted)
      for (const attempt of [
        () => admin.call("GET", "/users"),
        () => admin.ensureUser(someone),
      ])
        await expect(attempt()).rejects.toThrow("names it in `hosted`")
    }
    expect(sent).toEqual([])
  })

  it("never receives the default administrator", async () => {
    const { call, ensureUser, createUser, deleteUser, deleteUsers } =
      keycloakAdmin(HOSTED, undefined, HOSTED)
    for (const attempt of [
      () => call("GET", "/users"),
      () => callOfPrepare()("GET", "/users"),
      () => callOfPrepare()("PUT", "/users/1"),
      () => ensureUser(someone),
      () => createUser(someone),
      () => deleteUser("1"),
      () => deleteUsers("new", () => true),
    ])
      await expect(attempt()).rejects.toThrow("not on this machine")
    expect(sent).toEqual([])
  })

  it("keeps its accounts and gets no other, whoever asks and however it is written", async () => {
    const admin = keycloakAdmin(HOSTED, ADMIN, HOSTED)
    for (const call of [admin.call, callOfPrepare(ADMIN)])
      for (const [method, path] of [
        ["POST", "/users"],
        ["post", "/users"],
        ["POST", "/users/"],
        ["POST", "/users?a=/users/1/groups"],
        ["POST", "//users"],
        ["POST", "/users/1/.."],
        ["POST", "/users/1/%2e%2e/"],
        ["POST", "/../app/users"],
        ["POST", "/../other/users/1/groups"],
        ["POST", "/partialImport"],
        ["GET", "/../other/users"],
        ["PUT", "/../other/users/1"],
        ["PUT", "/../app-2/users/1"],
        ["DELETE", "/users/1"],
        ["delete", "/users/1"],
        ["DELETE", "/users/1/"],
        ["DELETE", "/users/1//"],
        ["DELETE", "/users/1/groups/../"],
        ["DELETE", "/users/1/;groups"],
        ["DELETE", "/users/1#/groups"],
        ["DELETE", "\\users\\1"],
        ["DELETE", ""],
      ] as const)
        await expect(call(method, path), `${method} ${path}`).rejects.toThrow(
          "Nothing is created or deleted",
        )
    await expect(admin.createUser(someone)).rejects.toThrow("Nothing is")
    await expect(admin.deleteUser("1")).rejects.toThrow("Nothing is")
    expect(sent).toEqual([])
    await expect(admin.ensureUser(someone)).rejects.toThrow("Nothing is")
    expect(sent.filter((line) => !line.endsWith("/token"))).toEqual([
      `GET https://id.example.test/admin/realms/app/users?username=someone&exact=true`,
    ])
  })

  it("still answers a project that gives its administrator", async () => {
    const call = callOfPrepare(ADMIN)
    const users = "https://id.example.test/admin/realms/app/users"
    await call("GET", "/users?username=someone")
    await call("PUT", "/users/1/reset-password", {})
    await call("POST", "/users/1/logout")
    await call("DELETE", "/users/1/groups/2")
    expect(sent.filter((line) => !line.endsWith("/token"))).toEqual([
      `GET ${users}?username=someone`,
      `PUT ${users}/1/reset-password`,
      `POST ${users}/1/logout`,
      `DELETE ${users}/1/groups/2`,
    ])
  })
})

it("creates and deletes accounts in a Keycloak on this machine", async () => {
  const local = keycloakAdmin("http://id.localhost:8080/realms/app")
  await local.ensureUser(someone)
  await local.call("DELETE", "/users/1")
  const users = "http://id.localhost:8080/admin/realms/app/users"
  expect(sent).toContain(`POST ${users}`)
  expect(sent).toContain(`DELETE ${users}/1`)
})
