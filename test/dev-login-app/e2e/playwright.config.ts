import { defineConfig } from "@playwright/test"

export default defineConfig({
  outputDir: process.env.JOURNEYS_OUTPUT,
  reporter: "line",
  use: { baseURL: process.env.E2E_BASE_URL },
})
