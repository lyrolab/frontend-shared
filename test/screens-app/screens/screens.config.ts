import { defineScreens } from "@lyrolab/frontend-shared/screens"

export default defineScreens({
  now: "2026-10-30T09:00:00.000Z",
  timeZone: "Europe/Paris",
  languages: { en: { locale: "en-US" } },
  themes: {
    light: { colorScheme: "light" },
    dark: { colorScheme: "dark", storage: { theme: "dark" } },
  },
  api: { prefix: "/api", contract: "openapi.json" },
  session: () => ({ user: "Alice" }),
  globals: { greeting: "Hello" },
  routes: () => ["/notes", "/archive", "*"],
  errorComponent: "ErrorState",
  loadingSelector: ".skeleton",
  standIns: { "./renderApp": "screens/renderApp.ts" },
})
