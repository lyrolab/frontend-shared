import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { coverageOf } from "../dist/screens/coverage.js"

// What the command does before it opens a browser.

const root = join(import.meta.dirname, "..")

const missingRoutes = (routes, paths) =>
  coverageOf(
    { root, routes: () => routes, components: [] },
    paths.map((path) => ({ path, components: [], dialogs: [] })),
  ).routes.missing

test("a path counts for the most precise route it fits", () => {
  const routes = [
    "*",
    "/files/$",
    "/files/$id",
    "/files/new",
    "/docs/*",
    "/a.b",
  ]
  for (const [path, route] of [
    ["/files/new", "/files/new"],
    ["/files/12", "/files/$id"],
    ["/files/12/pages/3", "/files/$"],
    ["/docs", "/docs/*"],
    ["/docs/a/b", "/docs/*"],
    ["/a.b", "/a.b"],
    ["/axb", "*"],
    ["/", "*"],
  ])
    assert.deepEqual(
      missingRoutes(routes, [path]),
      routes.filter((name) => name !== route),
      path,
    )
})

test("scenarios load in a package without a type, and their modules may touch the document", () => {
  const app = mkdtempSync(join(tmpdir(), "screens-typeless-"))
  try {
    mkdirSync(join(app, "node_modules/@lyrolab"), { recursive: true })
    mkdirSync(join(app, "screens/scenarios"), { recursive: true })
    symlinkSync(root, join(app, "node_modules/@lyrolab/frontend-shared"))
    const files = {
      "package.json": "{}",
      "screens/screens.config.ts": `
        import { defineScreens } from "@lyrolab/frontend-shared/screens"
        export default defineScreens({
          now: "2026-10-30T09:00:00.000Z",
          timeZone: "UTC",
          languages: { en: { locale: "en-US" } },
          api: { prefix: "/api" },
        })`,
      "screens/setup.ts": `
        export default { server: { use() {}, resetHandlers() {} } }`,
      "screens/scenarios/home.ts": `
        const style = document.createElement("style")
        style.setAttribute("data-from", "helper")
        document.head.appendChild(style)
        document.documentElement.classList.add("ready")
        document.addEventListener("click", () => {})
        window.addEventListener("resize", () => {})
        const dark = window.matchMedia("(prefers-color-scheme: dark)").matches
        const found = document.querySelector("#root") ?? document.getElementById("root")
        if (dark || found) throw new Error("Nothing is on this page")
        export default { name: "home", scenarios: { full: { path: "/" } } }`,
    }
    for (const [file, text] of Object.entries(files))
      writeFileSync(join(app, file), text)
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(root, "dist/screens/bin.js"), "--list"],
      { cwd: app, encoding: "utf8", env: { ...process.env, INIT_CWD: "" } },
    )
    assert.equal(stderr, "")
    assert.equal(stdout, "home.full.phone.en\nhome.full.desktop.en\n")
    assert.equal(status, 0)
  } finally {
    rmSync(app, { recursive: true, force: true })
  }
})
