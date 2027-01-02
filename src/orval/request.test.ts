// @vitest-environment node
import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios"
import { http as msw, HttpResponse } from "msw"
import { setupServer } from "msw/node"
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest"

import { createRequest } from "./request.js"

const server = setupServer(
  msw.all("http://api.test/echo", ({ request }) =>
    HttpResponse.json({
      authorization: request.headers.get("Authorization"),
      site: request.headers.get("X-Site"),
      query: new URL(request.url).search,
    }),
  ),
)

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

type Echo = { authorization: string | null; site: string | null; query: string }

const setup = () => {
  const http = axios.create({ baseURL: "http://api.test" })
  // An app that signs every call, whatever the call says.
  http.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    config.headers.set("Authorization", "Bearer app")
    return config
  })
  return { http, request: createRequest(http) }
}

const echo = { url: "/echo", method: "GET" }

it("returns the data of the answer, as the instance's own account", async () => {
  const { request } = setup()
  expect(await request<Echo>(echo)).toEqual({
    authorization: "Bearer app",
    site: null,
    query: "",
  })
})

it("never mixes the identities of calls made at the same time", async () => {
  const { request } = setup()
  const slow = (token: string, delay: number) => async () => {
    await new Promise((resolve) => setTimeout(resolve, delay))
    return token
  }
  const calls = Array.from({ length: 10 }, () => [
    request<Echo>(echo, {
      identity: slow("staff", 20),
      headers: { "X-Site": "one" },
    }),
    request<Echo>(echo, {
      identity: slow("customer", 1),
      headers: { "X-Site": "two" },
    }),
    request<Echo>(echo, { identity: null }),
    request<Echo>(echo),
  ]).flat()
  const answers = await Promise.all(calls)
  expect(
    answers.map(({ authorization, site }) => [authorization, site]),
  ).toEqual(
    Array.from({ length: 10 }, () => [
      ["Bearer staff", "one"],
      ["Bearer customer", "two"],
      [null, null],
      ["Bearer app", null],
    ]).flat(),
  )
})

it("sends an explicit identity without any credential of the instance", async () => {
  const seen: (string | null)[][] = []
  server.use(
    msw.get("http://api.test/echo", ({ request }) => {
      seen.push([
        request.headers.get("Authorization"),
        request.headers.get("Cookie"),
      ])
      return new HttpResponse()
    }),
  )
  const request = createRequest(
    axios.create({
      baseURL: "http://api.test",
      auth: { username: "app", password: "secret" },
      headers: { common: { Cookie: "session=app" } },
    }),
  )
  await request(echo)
  await request(echo, { identity: "staff" })
  await request(echo, { identity: null })
  await request(echo, { identity: null, headers: { Cookie: "theme=dark" } })
  expect(seen).toEqual([
    [`Basic ${btoa("app:secret")}`, "session=app"],
    ["Bearer staff", null],
    [null, null],
    [null, "theme=dark"],
  ])
})

it("never leaves when it is cancelled before its token arrives", async () => {
  const left = vi.fn()
  server.events.on("request:start", left)
  const { request } = setup()
  const controller = new AbortController()
  let give = (_token: string) => {}
  const identity = vi.fn(
    () => new Promise<string>((resolve) => (give = resolve)),
  )
  const call = request(echo, { identity, signal: controller.signal })
  await vi.waitFor(() => expect(identity).toHaveBeenCalled())
  controller.abort()
  // The token is still to come.
  await expect(call).rejects.toMatchObject({ code: AxiosError.ERR_CANCELED })
  give("late")
  await new Promise((resolve) => setTimeout(resolve, 10))

  const own = new AbortController()
  const abortWithToken = () => {
    own.abort()
    return "staff"
  }
  await expect(
    request(echo, { identity: abortWithToken, signal: own.signal }),
  ).rejects.toMatchObject({ code: AxiosError.ERR_CANCELED })

  const silent = new AbortController()
  const abortAndHang = () => {
    silent.abort()
    return new Promise<string>(() => {})
  }
  await expect(
    request(echo, { identity: abortAndHang, signal: silent.signal }),
  ).rejects.toMatchObject({ code: AxiosError.ERR_CANCELED })
  expect(left).not.toHaveBeenCalled()
})

it("reads a file as a blob in Node too, refused or not", async () => {
  const bytes = new Uint8Array([0, 200, 255])
  const { request } = setup()
  const file = { ...echo, responseType: "blob" as const }
  for (const status of [200, 409])
    server.use(
      msw.get(
        "http://api.test/echo",
        () =>
          new HttpResponse(bytes, {
            status,
            headers: { "Content-Type": "image/png" },
          }),
        { once: true },
      ),
    )
  const refused = await request(file).catch(
    (error: AxiosError) => error.response?.data,
  )
  for (const blob of [refused, await request(file)] as Blob[]) {
    expect(blob.type).toBe("image/png")
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes)
  }
})

it("reads a file as a blob when an interceptor repeats the call", async () => {
  const { http, request } = setup()
  const answers = [
    () => new HttpResponse("no", { status: 401 }),
    () => HttpResponse.error(),
    () => new HttpResponse("file"),
  ]
  server.use(msw.get("http://api.test/echo", () => answers.shift()!()))
  http.interceptors.response.use(undefined, (error: AxiosError) =>
    http.request(error.config!),
  )
  const file = await request<Blob>({ ...echo, responseType: "blob" })
  expect(file).toBeInstanceOf(Blob)
  expect(await file.text()).toBe("file")
})

it("asks for the token again when an interceptor repeats the call", async () => {
  const { http, request } = setup()
  server.use(
    msw.get(
      "http://api.test/echo",
      () => new HttpResponse(null, { status: 401 }),
      { once: true },
    ),
  )
  http.interceptors.response.use(undefined, (error: AxiosError) =>
    http.request(error.config!),
  )
  const identity = vi
    .fn<() => string>()
    .mockReturnValueOnce("old")
    .mockReturnValueOnce("new")
  const { authorization } = await request<Echo>(echo, { identity })
  expect(authorization).toBe("Bearer new")
})

it("accepts a status for one call only, and hands over its answer", async () => {
  const { request } = setup()
  server.use(
    msw.get(
      "http://api.test/echo",
      () => new HttpResponse(null, { status: 304, headers: { ETag: '"1"' } }),
    ),
  )
  const onResponse = vi.fn()
  const [accepted, refused] = await Promise.allSettled([
    request(echo, {
      validateStatus: (status) => status === 304,
      onResponse,
    }),
    request(echo),
  ])
  expect(accepted.status).toBe("fulfilled")
  expect(onResponse.mock.calls[0]?.[0]).toMatchObject({
    status: 304,
    headers: { etag: '"1"' },
  })
  expect(refused).toMatchObject({ reason: { response: { status: 304 } } })
})

it("stops for the query's signal or the caller's, without stopping another call", async () => {
  const { request } = setup()
  const [query, caller] = [new AbortController(), new AbortController()]
  const calls = Promise.allSettled([
    request({ ...echo, signal: query.signal }, { signal: caller.signal }),
    request(
      { ...echo, signal: caller.signal },
      { signal: new AbortController().signal },
    ),
    request(echo),
  ])
  query.abort()
  const first = await calls
  expect(first.map(({ status }) => status)).toEqual([
    "rejected",
    "fulfilled",
    "fulfilled",
  ])
  caller.abort()
  await expect(
    request({ ...echo, signal: caller.signal }),
  ).rejects.toMatchObject({ code: AxiosError.ERR_CANCELED })
})

it("sends and stops calls in a browser without AbortSignal.any", async () => {
  const any = Object.getOwnPropertyDescriptor(AbortSignal, "any")!
  Reflect.deleteProperty(AbortSignal, "any")
  try {
    const { request } = setup()
    const live = () => new AbortController()
    const [query, caller] = [live(), live()]
    const calls = Promise.allSettled([
      request(echo),
      request({ ...echo, signal: live().signal }, { signal: live().signal }),
      request({ ...echo, signal: query.signal }, { signal: live().signal }),
      request({ ...echo, signal: live().signal }, { signal: caller.signal }),
      request(
        { ...echo, signal: live().signal },
        { signal: AbortSignal.abort() },
      ),
    ])
    query.abort()
    caller.abort()
    expect((await calls).map(({ status }) => status)).toEqual([
      "fulfilled",
      "fulfilled",
      "rejected",
      "rejected",
      "rejected",
    ])

    const kept = live().signal
    const added = vi.spyOn(kept, "addEventListener")
    const removed = vi.spyOn(kept, "removeEventListener")
    await request({ ...echo, signal: live().signal }, { signal: kept })
    await expect(
      request({ url: "http://[", signal: live().signal }, { signal: kept }),
    ).rejects.toThrow()
    expect(added).toHaveBeenCalledTimes(2)
    expect(removed.mock.calls).toEqual(added.mock.calls)
  } finally {
    Object.defineProperty(AbortSignal, "any", any)
  }
})

it("repeats the key of a list, unless the instance writes lists its own way", async () => {
  const { http, request } = setup()
  const call = { ...echo, params: { tag: ["a", "b"] } }
  expect((await request<Echo>(call)).query).toBe("?tag=a&tag=b")
  http.defaults.paramsSerializer = { indexes: true }
  expect(decodeURI((await request<Echo>(call)).query)).toBe(
    "?tag[0]=a&tag[1]=b",
  )
})
