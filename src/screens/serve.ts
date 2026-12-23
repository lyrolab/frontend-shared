import { createReadStream, existsSync, statSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { extname, join } from "node:path"

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
}

/** Serves the built app on a free port, and the app itself at every path someone opens. */
export const serve = async (dist: string, entry = "index.html") => {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost")
    const asked = join(dist, decodeURIComponent(pathname))
    const found = existsSync(asked) && statSync(asked).isFile()
    if (!found && request.headers["sec-fetch-mode"] !== "navigate") {
      response.writeHead(404).end()
      return
    }
    const file = found ? asked : join(dist, entry)
    response.writeHead(200, {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      "Cache-Control": pathname.startsWith("/assets/")
        ? "max-age=31536000, immutable"
        : "no-cache",
    })
    createReadStream(file).pipe(response)
  })
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve)
  })
  const { port } = server.address() as AddressInfo
  return {
    address: `127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
