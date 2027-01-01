import { defineSetup } from "@lyrolab/frontend-shared/screens"
import { server } from "./server"

export default defineSetup({ server, translator: () => (key) => key })
