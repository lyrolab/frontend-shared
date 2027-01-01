import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import {
  escapeExpression,
  findCommand,
  lastLines,
  runCommand,
} from "./command.js"
import { CONTEXT, type RunContext } from "./context.js"
import { findUp } from "../dev-login/address.js"
import { NEVER_RAN, type Found } from "../journeys/reporter.js"
import type { Journey } from "./results.js"

/** The folder pnpm links packages from, when it keeps them for every repository. */
const findSharedPackages = (command: string) => {
  const installed = resolve(command, "../../@playwright/test")
  return existsSync(installed)
    ? /^.+\/links(?=\/@playwright\/)/.exec(realpathSync(installed))?.[0]
    : undefined
}

/** Runs the same command in Playwright's own image, whose fonts the reference pictures were drawn with. */
const inImage = async (
  e2e: string,
  [command, ...args]: [string, ...string[]],
  given: string[],
): Promise<[string, ...string[]]> => {
  const { stdout } = await runCommand([command, "--version"], {
    cwd: e2e,
    quiet: true,
  })
  const version = /\d+\.\d+\.\d+\S*/.exec(stdout)?.[0]
  const docker = await runCommand(
    ["docker", "info", "--format", "{{.SecurityOptions}}"],
    { cwd: e2e, quiet: true },
  )
  // The user who runs this, whose files the journeys read and write: root inside a rootless Docker.
  const user = docker.stdout.includes("rootless")
    ? "0:0"
    : `${process.getuid?.()}:${process.getgid?.()}`
  const repository = dirname(findUp(e2e, ".git") ?? e2e)
  const variables = Object.keys(process.env).filter(
    (name) => name === "CI" || name.startsWith("E2E_"),
  )
  const shared = findSharedPackages(command)
  const passed = [...variables, ...given, CONTEXT].flatMap((name) => [
    "--env",
    name,
  ])
  return [
    "docker",
    ..."run --rm --init --network host --ipc host".split(" "),
    "--user",
    user,
    ...passed,
    "--env",
    "HOME=/tmp",
    "--volume",
    `${repository}:${repository}`,
    ...(shared ? ["--volume", `${shared}:${shared}:ro`] : []),
    "--workdir",
    e2e,
    `mcr.microsoft.com/playwright:v${version}-noble`,
    command,
    ...args,
  ]
}

/** The files to load. Playwright takes expressions, whatever the case of their letters. */
const filesOf = (features: string[]) =>
  features.map(
    (name) => `/features/${escapeExpression(name)}/journeys\\.spec\\.ts$`,
  )

/** `variables` are those the run was given, beside `E2E_*`. */
export const createPlaywright = (
  e2e: string,
  context: Omit<RunContext, "output">,
  variables: string[],
  signal: AbortSignal,
) => {
  const command = findCommand(e2e, "playwright")
  const folderOf = (name: string) => join(context.results, "journeys", name)
  const run = async (name: string, args: string[], list = false) => {
    const output = folderOf(name)
    const own: [string, ...string[]] = [command, "test", ...args]
    const ended = await runCommand(
      context.compare && !list ? await inImage(e2e, own, variables) : own,
      {
        cwd: e2e,
        signal,
        quiet: list,
        env: { [CONTEXT]: JSON.stringify({ ...context, output }) },
      },
    )
    const file = `${output}.json`
    const found = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as Found)
      : {
          journeys: [],
          problems: [`Playwright stopped early.\n${lastLines(ended.output)}`],
        }
    return { ...found, code: ended.code }
  }

  return {
    /** The journeys of these features, or of all, without running them. */
    list: async (features: string[], shard: string[]): Promise<Found> => {
      const { journeys, problems } = await run(
        "plan",
        [...filesOf(features), ...shard, "--list", "--pass-with-no-tests"],
        true,
      )
      return {
        journeys: journeys.filter(
          ({ feature }) => features.length === 0 || features.includes(feature),
        ),
        problems,
      }
    },
    /** Runs them and says what each one came to. Leaves their traces in a folder of that name. */
    run: async (
      name: string,
      planned: Journey[],
      args: string[],
    ): Promise<Found> => {
      // What `--last-failed` reads: the one choice of Playwright that goes by id.
      const chosen = join(folderOf(name), ".last-run.json")
      const failedTests = planned.map(({ id }) => id)
      mkdirSync(dirname(chosen), { recursive: true })
      writeFileSync(chosen, JSON.stringify({ status: "failed", failedTests }))
      const { journeys, problems, code } = await run(name, [
        ...filesOf([...new Set(planned.map(({ feature }) => feature))]),
        "--last-failed",
        "--pass-with-no-tests",
        ...args,
      ])
      const ran = new Map(journeys.map((journey) => [journey.id, journey]))
      const done = planned.map(
        (journey): Journey =>
          ran.get(journey.id) ?? {
            ...journey,
            status: "failed",
            error: NEVER_RAN,
          },
      )
      if (journeys.some(({ id }) => !failedTests.includes(id)))
        problems.push("Playwright ran journeys it was not asked for.")
      const isTold =
        problems.length > 0 || done.some(({ status }) => status === "failed")
      if (code !== 0 && !isTold) problems.push("Playwright failed.")
      return { journeys: done, problems }
    },
  }
}

export type Playwright = ReturnType<typeof createPlaywright>
