import { devLogin } from "@lyrolab/frontend-shared/dev-login"
import { defineConfig } from "vite"
import { cookieServer } from "./cookieServer.ts"

export default defineConfig({
  plugins: [devLogin(), cookieServer(process.env.VITE_AUTHORITY ?? "")],
})
