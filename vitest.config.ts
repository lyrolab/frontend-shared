import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/{auth,dev-login}/**/*.test.{ts,tsx}"],
    setupFiles: ["./test/vitest-setup.ts"],
  },
})
