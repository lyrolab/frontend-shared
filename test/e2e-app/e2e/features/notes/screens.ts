import { sectionsOf } from "@lyrolab/frontend-shared/screens"
import { answerNotes, server } from "../../../web/screens/server"

const NOTE = { title: "Buy milk", writtenOn: "2026-10-30" }

// What this package's own tests expect of answers the contract does not have.
const ANSWERS: Record<string, [body: object, status?: number]> = {
  "wrong-field": [[{ name: "Buy milk" }]],
  "undescribed-409": [{ title: "Somebody else writes here" }, 409],
  "undescribed-500": [{ title: "The notes are away" }, 500],
}

export default sectionsOf<"en", "phone" | "desktop">()("notes", {
  list: {
    path: "/",
    viewports: ["phone"],
    open: () =>
      server.use(
        answerNotes(...(ANSWERS[process.env.E2E_STATE ?? ""] ?? [[NOTE]])),
      ),
  },
  empty: { path: "/", viewports: ["phone"] },
})
