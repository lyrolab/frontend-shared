import { defineConfig } from "vitest/config"

export default defineConfig({
  root: import.meta.dirname,
  resolve: { alias: { "@": `${import.meta.dirname}/src` } },
  test: { environment: "jsdom", include: ["test/**/*.test.{ts,tsx}"] },
})
