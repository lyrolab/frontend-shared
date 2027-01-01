import { existsSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { findCommand, runCommand } from "./command.js"
import { CONTEXT, type RunContext } from "./context.js"
import { findUp } from "../dev-login/address.js"
import type { Journey } from "./results.js"

interface Suite {
  title: string
  specs?: {
    title: string
    file: string
    line: number
    tests: {
      status: "expected" | "unexpected" | "flaky" | "skipped"
      results: { errors?: { message?: string }[] }[]
    }[]
  }[]
  suites?: Suite[]
}

interface Report {
  suites: Suite[]
  errors: { message?: string }[]
}

const STATUS = {
  expected: "passed",
  unexpected: "failed",
  flaky: "flaky",
  skipped: "skipped",
} as const

const plain = (message = "") => stripVTControlCharacters(message).trim()

const journeysOf = (suites: Suite[], above: string[] = []): Journey[] =>
  suites.flatMap(({ title, specs = [], suites: inner = [] }) => {
    // The outermost suite is the file.
    const names = above.length === 0 ? [""] : [...above, title]
    return [
      ...specs.flatMap((spec) =>
        spec.tests.map(({ status, results }) => {
          const error = results.flatMap(({ errors = [] }) => errors)[0]
          return {
            feature: /features\/([^/]+)\//.exec(`/${spec.file}`)?.[1] ?? "",
            title: [...names.filter(Boolean), spec.title].join(" › "),
            place: `${spec.file}:${spec.line}`,
            status: STATUS[status],
            ...(error && { error: plain(error.message) }),
          }
        }),
      ),
      ...journeysOf(inner, names),
    ]
  })

const readReport = (text: string) => {
  const { suites, errors } = JSON.parse(text) as Report
  return {
    journeys: journeysOf(suites),
    problems: errors.map(({ message }) => plain(message)),
  }
}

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
  const passed = [...variables, CONTEXT].flatMap((name) => ["--env", name])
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

export const createPlaywright = (
  e2e: string,
  context: Omit<RunContext, "output">,
  signal: AbortSignal,
) => {
  const command = findCommand(e2e, "playwright")
  const run = async (args: string[], output: string, list: boolean) => {
    const own: [string, ...string[]] = [command, "test", ...args]
    return runCommand(
      context.compare && !list ? await inImage(e2e, own) : own,
      {
        cwd: e2e,
        signal,
        quiet: list,
        env: { [CONTEXT]: JSON.stringify({ ...context, output }) },
      },
    )
  }

  return {
    /** The journeys these arguments choose, without running them. */
    list: async (args: string[]) => {
      const { stdout, output } = await run(
        [...args, "--list", "--reporter=json", "--pass-with-no-tests"],
        context.results,
        true,
      )
      const start = stdout.indexOf("{")
      if (start < 0) return { journeys: [], problems: [plain(output)] }
      return readReport(stdout.slice(start))
    },
    /** Runs them, and leaves their traces in a folder of that name. */
    run: async (name: string, args: string[]) => {
      const output = join(context.results, "journeys", name)
      const { code } = await run(
        [...args, "--pass-with-no-tests"],
        output,
        false,
      )
      const file = `${output}.json`
      if (!existsSync(file))
        return { journeys: [], problems: ["Playwright stopped early."] }
      const { journeys, problems } = readReport(readFileSync(file, "utf8"))
      const isTold =
        problems.length > 0 ||
        journeys.some(({ status }) => status === "failed")
      if (code !== 0 && !isTold) problems.push("Playwright failed.")
      return { journeys, problems }
    },
  }
}

export type Playwright = ReturnType<typeof createPlaywright>
