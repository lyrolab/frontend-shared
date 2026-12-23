import { sectionsOf } from "@lyrolab/frontend-shared/screens"
import { http, HttpResponse } from "msw"
import { server } from "../../test/server"

const NOTES = "*/api/notes"

/** Each of these must be reported: a picture that only looks fine is worse than none. */
export default sectionsOf<"en", "phone" | "desktop">()("mistakes", {
  "hidden-error": {
    path: "/notes",
    viewports: ["phone"],
    open: () =>
      server.use(http.get(NOTES, () => HttpResponse.json({}, { status: 500 }))),
  },
  "no-error": { path: "/notes", viewports: ["phone"], expects: "error" },
  "no-control": {
    path: "/notes",
    viewports: ["phone"],
    act: ({ page }) => page.getByText("Nowhere").click({ timeout: 300 }),
  },
  crashed: {
    path: "/notes",
    viewports: ["phone"],
    act: ({ page }) =>
      page.evaluate(() => {
        setTimeout(() => {
          throw new Error("Boom")
        }, 10)
      }),
  },
  blank: {
    path: "/notes",
    viewports: ["phone"],
    act: ({ page }) =>
      page.evaluate(() => {
        document.getElementById("root")!.style.display = "none"
        document.cookie = "left=behind"
      }),
  },
  unmocked: {
    path: "/notes",
    viewports: ["phone"],
    act: ({ page }) =>
      page.evaluate(async () => {
        await fetch("/api/other")
        await fetch("/nowhere.json")
        await fetch("https://example.com/track").catch(() => {})
      }),
  },
  stuck: { path: "/lab/stuck", viewports: ["phone"] },
  "wrong-shape": {
    path: "/notes",
    viewports: ["phone"],
    open: () =>
      server.use(http.get(NOTES, () => HttpResponse.json([{ name: "x" }]))),
  },
})
