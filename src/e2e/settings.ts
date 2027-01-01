import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { findUp } from "../dev-login/address.js"
import { importDefault } from "./importDefault.js"

/** What `e2e/settings.ts` exports by default. An ordinary project has no such file. */
export interface E2eSettings {
  /** `false` for an app that cannot show its screens with fake data. Say why beside it. */
  screens?: false
  /** The service of `worker.config.mjs` the journeys open, and whose package has the screens: `frontend` by default. */
  frontend?: string
}

export const readSettings = async (e2e: string) => {
  const file = join(e2e, "settings.ts")
  const settings = existsSync(file)
    ? await importDefault<E2eSettings>(file)
    : {}
  return { frontend: "frontend", ...settings }
}

/** The package the front end runs in. Another process loads the config, which may read keys as it does. */
export const findFrontend = (e2e: string, service: string) => {
  const config = findUp(e2e, "worker.config.mjs")
  if (!config) throw new Error(`No worker.config.mjs above ${e2e}`)
  const script = `
    const { default: config } = await import(${JSON.stringify(pathToFileURL(config).href)})
    const service = config.services[${JSON.stringify(service)}]
    process.stdout.write("\\n" + JSON.stringify(service ? (service.cwd ?? ".") : null))
    process.exit()`
  const { status, stdout } = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", script],
    { cwd: dirname(config), encoding: "utf8" },
  )
  const answer = stdout?.trim().split("\n").pop()
  if (status !== 0 || !answer) throw new Error(`${config} cannot be loaded`)
  const folder = JSON.parse(answer) as string | null
  if (folder === null)
    throw new Error(
      `${config} has no service named ${service}: name the front end's one in e2e/settings.ts`,
    )
  return resolve(dirname(config), folder)
}
