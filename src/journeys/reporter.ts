import type {
  FullConfig,
  Reporter,
  Suite,
  TestCase,
  TestError,
} from "@playwright/test/reporter"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, relative } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { readContext } from "../e2e/context.js"
import type { Journey } from "../e2e/results.js"

/** What Playwright found or ran, as `lyro-e2e` reads it. */
export interface Found {
  journeys: Journey[]
  /** What went wrong beside the journeys themselves. */
  problems: string[]
}

export const NEVER_RAN = "It was planned, and did not run."

const plain = ({ message = "" }: TestError) =>
  stripVTControlCharacters(message).trim()

/**
 * What a journey came to. Playwright's own word for it calls flaky one that failed and was then
 * skipped, and skipped one that never ran.
 */
export const statusOf = ({
  expectedStatus,
  results,
}: {
  expectedStatus: TestCase["expectedStatus"]
  results: Pick<TestCase["results"][number], "status">[]
}): Journey["status"] => {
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

/** Writes each journey with Playwright's own id, which its JSON report drops with several projects. */
export default class JourneysReporter implements Reporter {
  private folder = ""
  private suite?: Suite
  private problems: string[] = []

  printsToStdio() {
    return false
  }

  onBegin({ rootDir }: FullConfig, suite: Suite) {
    this.folder = rootDir
    this.suite = suite
  }

  onError(error: TestError) {
    this.problems.push(plain(error))
  }

  onEnd() {
    const found: Found = {
      journeys: (this.suite?.allTests() ?? []).map((test) => this.read(test)),
      problems: this.problems,
    }
    const file = `${readContext().output}.json`
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(found))
  }

  private read(test: TestCase): Journey {
    const [, , file = "", ...titles] = test.titlePath()
    const status = statusOf(test)
    const error = test.results.flatMap(({ errors }) => errors)[0]
    return {
      id: test.id,
      feature: /^features\/([^/]+)\//.exec(file)?.[1] ?? "",
      title: titles.filter(Boolean).join(" › "),
      place: `${relative(this.folder, test.location.file)}:${test.location.line}`,
      movesClock: test.tags.includes("@clock"),
      status,
      ...(status === "failed" && { error: NEVER_RAN }),
      ...(error && { error: plain(error) }),
    }
  }
}
