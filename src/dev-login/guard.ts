import type { IncomingMessage } from "node:http"
import { isLoopback } from "./http.js"

const isThisMachine = (address = "") =>
  address === "::1" || /^(?:::ffff:)?127\./.test(address)

/**
 * Why a request gets no answer, or `null` when it comes from one of the app's own addresses and
 * is addressed to it. A page of another site reaches this server too, under its own name when
 * that name points to this machine, so the address and the sender must both be exact.
 */
export const findRefusal = (
  request: IncomingMessage,
  origins: string[],
): string | null => {
  if (!isThisMachine(request.socket.remoteAddress))
    return "The dev sign-in answers only the machine it runs on."

  const host = request.headers.host ?? request.headers[":authority"]
  const own = origins.find((origin) => new URL(origin).host === host)
  if (!own) {
    const isLocal =
      URL.canParse(`http://${String(host)}`) &&
      isLoopback(`http://${String(host)}`)
    return isLocal && origins.length > 0
      ? `The dev sign-in answers only at ${origins.join(" and ")}.`
      : "The dev sign-in answers only at the app's own address."
  }

  const { origin } = request.headers
  const isRead = request.method === "GET" || request.method === "HEAD"
  const site = request.headers["sec-fetch-site"]
  const isOwn =
    (origin === own || (isRead && origin === undefined)) &&
    (site === undefined ||
      site === "same-origin" ||
      (isRead && site === "none"))
  return isOwn
    ? null
    : "The dev sign-in does not open from another site. Type or paste its address instead."
}

/** The address a request that `findRefusal` accepts was sent to. */
export const addressOf = (request: IncomingMessage, origins: string[]) => {
  const host = request.headers.host ?? request.headers[":authority"]
  return origins.find((origin) => new URL(origin).host === host) ?? ""
}
