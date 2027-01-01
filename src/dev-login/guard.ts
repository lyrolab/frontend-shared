import type { IncomingMessage } from "node:http"
import { isLoopback } from "./http.js"

const isThisMachine = (address = ""): boolean =>
  address === "::1" || /^(?:::ffff:)?127\./.test(address)

/** Whether this machine sent a request, and not another one through a proxy that runs here. */
export const isFromThisMachine = ({
  socket,
  headers,
}: IncomingMessage): boolean => {
  const forwarded = String(headers["x-forwarded-for"] ?? "")
    .split(",")
    .map((address) => address.trim().replace(/^\[(.*)\](?::\d+)?$/, "$1"))
    .filter(Boolean)
  return [socket.remoteAddress, ...forwarded].every(isThisMachine)
}

/** A request the dev sign-in answers. */
export interface Accepted {
  /** The app's address it was sent to. */
  origin: string
  /** Whether the app, or the person at the address bar, sent it. Otherwise it only gets to see the page. */
  isOwn: boolean
}

/**
 * Who sent a request, or why it gets no answer. A page of another site reaches this server too,
 * under its own name when that name points to this machine, so the address and the sender must
 * both be exact. Another site can only link to the page.
 */
export const examine = (
  { method, headers }: IncomingMessage,
  isPage: boolean,
  origins: string[],
): Accepted | { refusal: string } => {
  const host = headers.host ?? headers[":authority"]
  const origin = origins.find((own) => new URL(own).host === host)
  if (!origin) {
    const isLocal =
      URL.canParse(`http://${String(host)}`) &&
      isLoopback(`http://${String(host)}`)
    return {
      refusal:
        isLocal && origins.length > 0
          ? `The dev sign-in answers only at ${origins.join(" and ")}.`
          : "The dev sign-in answers only at the app's own address.",
    }
  }

  // Another site can have the page loaded ahead, which the browser then sends as if the person asked.
  if (headers["sec-purpose"] !== undefined)
    return { refusal: "The dev sign-in is not loaded ahead." }

  const site = headers["sec-fetch-site"]
  const isSameOrigin = site === undefined || site === "same-origin"
  if (headers.origin === origin && isSameOrigin) return { origin, isOwn: true }

  if (isPage && method === "GET" && headers.origin === undefined) {
    if (site === "same-origin" || site === "none")
      return { origin, isOwn: true }
    const isOpenedInTab =
      headers["sec-fetch-mode"] === "navigate" &&
      headers["sec-fetch-dest"] === "document"
    // Browsers leave `Sec-Fetch-Site` out at an address they do not trust, so nothing tells a link apart.
    if (site === undefined || isOpenedInTab) return { origin, isOwn: false }
  }
  return { refusal: "The dev sign-in does not answer another site." }
}
