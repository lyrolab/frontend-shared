import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/{auth,dev-login,e2e,orval,screens}/**/*.test.{ts,tsx}"],
    setupFiles: ["./test/vitest-setup.ts"],
  },
})
