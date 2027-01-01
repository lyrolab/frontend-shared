import { readFileSync } from "node:fs"
import { findUp } from "../dev-login/address.js"
import { readJson } from "../dev-login/http.js"

export interface Runtime {
  status?: string
  mode?: string
  services: Record<string, { origin: string; url: string } | undefined>
}

/** The environment, when it runs with fakes: journeys touch no other data. */
export const readFakes = (): Runtime | undefined => {
  const file = findUp(process.cwd(), ".worker/runtime.json")
  const runtime = file
    ? (readJson(readFileSync(file, "utf8")) as Runtime | undefined)
    : undefined
  return runtime?.status === "running" && runtime.mode === "fakes"
    ? runtime
    : undefined
}

/** The address of a service of `worker.config.mjs`, for a script; a page opens its `origin`. */
export const serviceOf = (name: string): { origin: string; url: string } => {
  const service = readFakes()?.services[name]
  if (!service)
    throw new Error(`No service named ${name} runs with \`worker up --fakes\``)
  return service
}
