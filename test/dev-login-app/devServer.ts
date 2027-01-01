import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLogger, createServer, type InlineConfig } from "vite"
import { send } from "../../src/dev-login/http.js"
import { devLogin, type DevLoginOptions } from "../../src/dev-login/plugin.js"

/** An empty app in a folder of its own, with `session` as its session file. */
export const createApp = (session: string) => {
  const folder = mkdtempSync(join(tmpdir(), "dev-login-"))
  const write = (file: string, text: string) => {
    mkdirSync(join(folder, file, ".."), { recursive: true })
    writeFileSync(join(folder, file), text)
  }
  write("web/index.html", "<title>App</title>")
  write("e2e/session.ts", session)
  return {
    folder,
    root: join(folder, "web"),
    write,
    remove: () => rmSync(folder, { recursive: true, force: true }),
  }
}

export type App = ReturnType<typeof createApp>

/** A real dev server of that app, every line of its log, and a way to ask it anything. */
export const startDevServer = async (
  { root }: App,
  { server, plugins }: InlineConfig = {},
  options?: DevLoginOptions,
) => {
  const log: string[] = []
  const customLogger = createLogger("info")
  for (const level of ["info", "warn", "error", "warnOnce"] as const)
    customLogger[level] = (message) => {
      log.push(message)
    }
  const vite = await createServer({
    root,
    configFile: false,
    customLogger,
    plugins: [devLogin(options), plugins],
    // Without Vite's own check of the host, so that only the plugin's can refuse.
    server: { port: 0, allowedHosts: true, ...server },
  })
  await vite.listen()
  const { port } = vite.httpServer!.address() as AddressInfo
  const origin = `http://localhost:${port}`
  const post = (
    path: string,
    body: object,
    headers: Record<string, string> = {},
    method = "POST",
  ) =>
    send(`${origin}/dev-login${path}`, {
      method,
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    })
  return {
    origin,
    port,
    log,
    post,
    get: (path: string, headers?: Record<string, string>) =>
      send(`${origin}${path}`, { headers }),
    signIn: (as: string, headers?: Record<string, string>) =>
      post("/session", { as }, headers),
    restart: () => vite.restart(),
    close: () => vite.close(),
  }
}

export type DevServer = Awaited<ReturnType<typeof startDevServer>>
