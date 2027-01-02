import { picture, sectionsOf } from "@lyrolab/frontend-shared/screens"
import { http } from "msw"
import { server } from "../../test/server"

const at = (name: string) => ({
  path: `/lab/${name}`,
  viewports: ["phone"] as const,
})

export default sectionsOf<"en", "phone" | "desktop">()("lab", {
  ask: at("ask"),
  plain: at("plain"),
  drawer: at("drawer"),
  carousel: {
    ...at("carousel"),
    open: () =>
      server.use(
        http.get("*/api/photos/:id", ({ params }) =>
          picture(String(params.id)),
        ),
      ),
  },
  held: {
    ...at("held"),
    act: ({ hold, page }) => hold(page.getByText("Hold here")),
  },
  loaded: at("loaded"),
  "seen-pseudo": at("seen-pseudo"),
  "seen-line": at("seen-line"),
  "seen-contents": at("seen-contents"),
  "seen-late": at("seen-late"),
  "seen-border": at("seen-border"),
  "seen-opening": at("seen-opening"),
  document: { path: "/document", viewports: ["phone"] },
  skeleton: { ...at("skeleton"), expects: "loading" },
  toast: at("toast"),
  "toast-beside": at("toast-beside"),
  footer: at("footer"),
  moving: at("moving"),
  moved: at("moved"),
  restless: at("restless"),
  scroll: at("scroll"),
})
