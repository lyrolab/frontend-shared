import { devices, type PlaywrightTestConfig } from "@playwright/test"
import { lyrolabPlaywright } from "@lyrolab/frontend-shared/playwright"
import { fileURLToPath } from "node:url"
import { readContext } from "../e2e/context.js"
import { readFakes } from "./runtime.js"

const ci = !!process.env.CI
const beside = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const { output, compare, frontend } = readContext()

/** Playwright's settings for the journeys of `e2e/features`, on the app `worker up --fakes` runs. */
const journeys: PlaywrightTestConfig = {
  ...lyrolabPlaywright,
  testDir: ".",
  testMatch: "**/features/*/journeys.spec.ts",
  globalSetup: beside("expectFakes.js"),
  snapshotPathTemplate: "{testDir}/{testFileDir}/pictures/{arg}{ext}",
  updateSnapshots: ci || compare ? "none" : "missing",
  outputDir: output,
  reporter: [["list"], [beside("reporter.js")]],
  retries: ci ? 1 : 0,
  // A dev server takes its time for the first page.
  timeout: 60_000,
  expect: { ...lyrolabPlaywright.expect, timeout: 10_000 },
  use: {
    ...lyrolabPlaywright.use,
    baseURL: readFakes()?.services[frontend]?.origin,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
}

export default journeys
