import { existsSync, readFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { dirname, join } from "node:path"
import type { ViteDevServer } from "vite"
import { readJson } from "./http.js"

/** The file in `folder` or its nearest parent that has it. */
export const findUp = (folder: string, file: string): string | undefined => {
  const found = join(folder, file)
  if (existsSync(found)) return found
  const parent = dirname(folder)
  return parent === folder ? undefined : findUp(parent, file)
}

interface WorkerEnv {
  status?: string
  services?: Record<string, { privatePort?: number; origin?: string }>
}

/** `worker up` gives the browser another name and port than those the dev server listens on. */
const workerOrigin = (root: string, port: number) => {
  const file = findUp(root, ".worker/runtime.json")
  const env = file && (readJson(readFileSync(file, "utf8")) as WorkerEnv)
  if (!env || (env.status !== "starting" && env.status !== "running"))
    return undefined
  return Object.values(env.services ?? {}).find(
    ({ privatePort }) => privatePort === port,
  )?.origin
}

/** The one address a browser opens this dev server at, when it can be known. */
export const originOf = (server: ViteDevServer): string | undefined => {
  const address = server.httpServer?.address() as AddressInfo | null | undefined
  if (!address) return undefined
  const origin =
    workerOrigin(server.config.root, address.port) ??
    server.resolvedUrls?.local[0]
  return origin && new URL(origin).origin
}
