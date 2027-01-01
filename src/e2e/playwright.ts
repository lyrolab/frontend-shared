import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { findCommand, runCommand } from "./command.js"
import { CONTEXT, type RunContext } from "./context.js"
import { hideCredentials } from "./credentials.js"
import { findUp } from "../dev-login/address.js"
import type { Journey } from "./results.js"

type TestStatus = "passed" | "failed" | "timedOut" | "skipped" | "interrupted"

interface Spec {
  title: string
  file: string
  line: number
  tags: string[]
  tests: {
    projectName: string
    expectedStatus: TestStatus
    results: { status: TestStatus; errors?: { message?: string }[] }[]
  }[]
}

interface Suite {
  title: string
  specs?: Spec[]
  suites?: Suite[]
}

interface Report {
  suites: Suite[]
  errors: { message?: string }[]
}

/** A journey as Playwright's report has it, with the names of the groups it is in. */
interface Found extends Journey {
  titles: string[]
}

/** Between the names of a journey, in the lists `--test-list` takes. */
const SEPARATOR = " › "

/** Such a list has one test a line, and trims each name. */
const canBeListed = ({ titles }: Found) =>
  titles.every((name) => name === name.trim() && !/[›\n]/.test(name))

const NEVER_RAN = "It was planned, and did not run."

const plain = (message = "") =>
  hideCredentials(stripVTControlCharacters(message).trim())

/**
 * What a journey came to. Playwright's own word for it calls flaky one that failed and was then
 * skipped, and skipped one that never ran.
 */
export const statusOf = ({
  expectedStatus,
  results,
}: Pick<
  Spec["tests"][number],
  "expectedStatus" | "results"
>): Journey["status"] => {
  const ran = results.flatMap(({ status }) =>
    status === "skipped" ? [] : [status],
  )
  if (ran.length === 0)
    return results.length > 0 && expectedStatus === "skipped"
      ? "skipped"
      : "failed"
  if (ran.at(-1) !== expectedStatus) return "failed"
  return ran.every((status) => status === expectedStatus) ? "passed" : "flaky"
}

const journeysOf = (suites: Suite[], above: string[] = []): Found[] =>
  suites.flatMap(({ title, specs = [], suites: inner = [] }) => {
    const names = [...above, title]
    return [
      ...specs.flatMap(({ file, line, tags, tests, title: last }) =>
        tests.map(({ projectName, ...test }) => {
          // The outermost suite is the file.
          const titles = [...names.slice(1), last]
          const status = statusOf(test)
          const error = test.results.flatMap(({ errors = [] }) => errors)[0]
          return {
            id: [`[${projectName}]`, file, ...titles].join(SEPARATOR),
            feature: /^features\/([^/]+)\//.exec(file)?.[1] ?? "",
            title: titles.filter(Boolean).join(SEPARATOR),
            titles,
            place: `${file}:${line}`,
            movesClock: tags.includes("clock"),
            status,
            ...(status === "failed" && { error: NEVER_RAN }),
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

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** `variables` are those the run was given, beside `E2E_*`. */
export const createPlaywright = (
  e2e: string,
  context: Omit<RunContext, "output">,
  variables: string[],
  signal: AbortSignal,
) => {
  const command = findCommand(e2e, "playwright")
  const run = async (args: string[], output: string, list: boolean) => {
    const own: [string, ...string[]] = [command, "test", ...args]
    return runCommand(
      context.compare && !list ? await inImage(e2e, own, variables) : own,
      {
        cwd: e2e,
        signal,
        quiet: list,
        env: { [CONTEXT]: JSON.stringify({ ...context, output }) },
      },
    )
  }

  return {
    /** The journeys of these features, or of all, without running them. */
    list: async (features: string[], shard: string[]) => {
      const files = features.map((name) => `features/${name}/journeys.spec.ts`)
      const { stdout, output } = await run(
        [
          // Playwright takes an expression, whatever the case of its letters.
          ...files.map((file) => `/${escape(file)}$`),
          ...shard,
          "--list",
          "--reporter=json",
          "--pass-with-no-tests",
        ],
        context.results,
        true,
      )
      const start = stdout.indexOf("{")
      if (start < 0) return { journeys: [], problems: [plain(output)] }
      const { journeys: all, problems } = readReport(stdout.slice(start))
      const journeys = all.filter(
        ({ feature }) => features.length === 0 || features.includes(feature),
      )
      for (const journey of journeys)
        if (!canBeListed(journey))
          problems.push(
            `Playwright cannot be asked for “${journey.title}” (${journey.place}) alone: take the “›”, the line break and the spaces around it out of its name.`,
          )
      return { journeys, problems }
    },
    /** Runs them and says what each one came to. Leaves their traces in a folder of that name. */
    run: async (name: string, planned: Journey[], args: string[]) => {
      const output = join(context.results, "journeys", name)
      const list = `${output}.txt`
      mkdirSync(dirname(list), { recursive: true })
      writeFileSync(list, planned.map(({ id }) => `${id}\n`).join(""))
      const { code } = await run(
        ["--test-list", list, "--pass-with-no-tests", ...args],
        output,
        false,
      )
      const file = `${output}.json`
      const { journeys: found, problems } = existsSync(file)
        ? readReport(readFileSync(file, "utf8"))
        : { journeys: [], problems: ["Playwright stopped early."] }
      const journeys = planned.flatMap((journey): Journey[] => {
        const ran = found.filter(({ id }) => id === journey.id)
        return ran.length > 0
          ? ran
          : [{ ...journey, status: "failed", error: NEVER_RAN }]
      })
      const isTold =
        problems.length > 0 ||
        journeys.some(({ status }) => status === "failed")
      if (code !== 0 && !isTold) problems.push("Playwright failed.")
      return { journeys, problems }
    },
  }
}

export type Playwright = ReturnType<typeof createPlaywright>
