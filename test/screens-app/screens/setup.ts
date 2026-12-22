import { defineSetup } from "@lyrolab/frontend-shared/screens"
import { server } from "../test/server"

export default defineSetup({
  server,
  translator: () => (key) =>
    ({ new: "New note", private: "Private" })[key] ?? key,
})
