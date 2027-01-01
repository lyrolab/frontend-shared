import type { E2eSettings } from "@lyrolab/frontend-shared/journeys"

const settings: E2eSettings =
  process.env.E2E_STATE === "screens-off" ? { screens: false } : {}

export default settings
