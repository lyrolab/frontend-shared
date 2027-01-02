// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest"
import type * as http from "./http.js"
import { keycloakAdmin } from "./keycloak.js"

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

it("sends nothing to a Keycloak on another machine, whoever its administrator is", async () => {
  for (const given of [undefined, ADMIN]) {
    const { call, ensureUser, createUser, deleteUser, deleteUsers } =
      keycloakAdmin(HOSTED, given)
    for (const attempt of [
      () => call("GET", "/users"),
      () => call("PUT", "/users/1"),
      () => ensureUser(someone),
      () => createUser(someone),
      () => deleteUser("1"),
      () => deleteUsers("new", () => true),
    ])
      await expect(attempt()).rejects.toThrow(
        `${HOSTED} is not on this machine`,
      )
  }
  expect(sent).toEqual([])
})

it("creates and deletes accounts in a Keycloak on this machine", async () => {
  const local = keycloakAdmin("http://id.localhost:8080/realms/app")
  await local.ensureUser(someone)
  await local.call("DELETE", "/users/1")
  const users = "http://id.localhost:8080/admin/realms/app/users"
  expect(sent).toContain(`POST ${users}`)
  expect(sent).toContain(`DELETE ${users}/1`)
})
