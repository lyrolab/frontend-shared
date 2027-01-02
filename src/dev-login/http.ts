import { request as httpRequest, type IncomingHttpHeaders } from "node:http"
import { request as httpsRequest } from "node:https"
import type { LookupFunction } from "node:net"

/** An error in the words of this package. `detail` is in those of a server, which can quote anything. */
export class DevLoginError extends Error {
  readonly safeMessage: string

  constructor(message: string, detail?: string) {
    super(detail ? `${message}: ${detail}` : message)
    this.safeMessage = message
  }
}

const LOOPBACK = [
  { address: "127.0.0.1", family: 4 },
  { address: "::1", family: 6 },
]

const isLocalName = (hostname: string) =>
  hostname === "localhost" || hostname.endsWith(".localhost")

export const isHttpAddress = (address: unknown): address is string =>
  typeof address === "string" &&
  URL.canParse(address) &&
  /^https?:$/.test(new URL(address).protocol)

/** Whether an address can only be this machine. */
export const isLoopback = (url: string): boolean => {
  const { hostname } = new URL(url)
  return (
    isLocalName(hostname) ||
    hostname === "[::1]" ||
    /^127\.\d+\.\d+\.\d+$/.test(hostname)
  )
}

/** Refuses an address of another machine, which must receive nothing of the dev sign-in. */
export const expectLocal = (address: string) => {
  if (isHttpAddress(address) && isLoopback(address)) return
  // The query of a redirection holds the secrets of a sign-in.
  const [shown] = address.split(/[?#]/)
  throw new DevLoginError(
    `${shown} is not on this machine, and the dev sign-in sends nothing anywhere else. Point the app and the \`authority\` of e2e/session.ts at a local Keycloak, or sign in with the app's own form.`,
  )
}

// Browsers send every `*.localhost` name to this machine; not every system's resolver does.
const lookupLoopback: LookupFunction = (_hostname, options, callback) => {
  if (options.all) callback(null, LOOPBACK)
  else callback(null, "127.0.0.1", 4)
}

export interface Reply {
  status: number
  headers: IncomingHttpHeaders
  cookies: string[]
  text: string
}

/** One HTTP request, without following a redirection. */
export const send = (
  address: string,
  {
    method = "GET",
    headers = {},
    body,
  }: {
    method?: string
    headers?: Record<string, string>
    body?: string | URLSearchParams
  } = {},
): Promise<Reply> => {
  const url = new URL(address)
  const form = body instanceof URLSearchParams
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      {
        method,
        agent: false,
        headers: {
          ...(form && { "Content-Type": "application/x-www-form-urlencoded" }),
          ...(body !== undefined && {
            "Content-Length": String(Buffer.byteLength(body.toString())),
          }),
          ...headers,
        },
        ...(isLocalName(url.hostname) && { lookup: lookupLoopback }),
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on("data", (chunk: Buffer) => chunks.push(chunk))
        response.on("error", reject)
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            cookies: response.headers["set-cookie"] ?? [],
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        )
      },
    )
    request.on("error", (error: NodeJS.ErrnoException) =>
      reject(
        new DevLoginError(
          `${url.origin} does not answer (${error.code ?? "error"})`,
        ),
      ),
    )
    request.end(body?.toString())
  })
}

/** Reads JSON, or gives `undefined`: the parser's own error would quote the text, and a token with it. */
export const readJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)
