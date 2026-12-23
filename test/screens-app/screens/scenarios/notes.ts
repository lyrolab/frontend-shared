import { sectionsOf } from "@lyrolab/frontend-shared/screens"
import { http, HttpResponse } from "msw"
import { openNotes, server } from "../../test/server"

const NOTES = "*/api/notes"

export default sectionsOf<"en", "phone" | "desktop", "light" | "dark">()(
  "notes",
  {
    full: {
      themes: ["light", "dark"],
      open: () => openNotes(["Buy milk", "Call Noa"]),
    },
    sheet: {
      open: () => openNotes(["Buy milk"]),
      viewports: ["phone"],
      act: async ({ tap, hold, touch, t, page }) => {
        await page.evaluate(() => {
          addEventListener("touchstart", ({ timeStamp }) => {
            const start = timeStamp
            addEventListener("touchend", (end) => {
              document.body.dataset.held = String(end.timeStamp - start)
            })
          })
        })
        await hold(page.getByText("Buy milk"))
        const held = await page.evaluate(() =>
          Number(document.body.dataset.held),
        )
        if (!touch || !(held > 500)) throw new Error(`Held for ${held} ms`)
        await tap(t("new"))
        await tap(t("private"), "checkbox")
        if (!(await page.getByRole("checkbox").isChecked()))
          throw new Error("The toggle did not change")
      },
    },
    long: {
      viewports: ["phone"],
      open: () =>
        openNotes(
          Array.from({ length: 60 }, (_, index) => `Note ${index + 1}`),
        ),
    },
    offline: {
      path: "/notes",
      viewports: ["phone"],
      act: async ({ goOffline, page }) => {
        await goOffline()
        const reached = await page.evaluate(() =>
          fetch("/api/notes").then(
            () => true,
            () => false,
          ),
        )
        if (reached) throw new Error("A call went through offline")
      },
    },
    loading: {
      path: "/notes",
      viewports: ["phone"],
      expects: "loading",
      open: () =>
        server.use(http.get(NOTES, () => new Promise<never>(() => {}))),
    },
    error: {
      path: "/notes",
      viewports: ["phone"],
      expects: "error",
      open: () =>
        server.use(
          http.get(NOTES, () => HttpResponse.json({}, { status: 500 })),
        ),
    },
  },
)
