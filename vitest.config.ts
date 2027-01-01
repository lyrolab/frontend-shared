import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/{auth,dev-login,e2e}/**/*.test.{ts,tsx}"],
    setupFiles: ["./test/vitest-setup.ts"],
  },
})
