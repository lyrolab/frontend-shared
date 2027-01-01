import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, test } from "node:test"
import { fileURLToPath } from "node:url"

import { containsName, parseNames } from "../scripts/private-names.mjs"

const script = fileURLToPath(
  new URL("../scripts/private-names.mjs", import.meta.url),
)
const NAMES = "zorblax\nacme/gizmos\n"

let dir
let root

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "private-names-"))
  root = join(dir, "repository")
  mkdirSync(root)
  execFileSync("git", ["init", "-q", root])
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

function track(path, content) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  execFileSync("git", ["-C", root, "add", "--all"])
}

function check({ names = NAMES, title = "feat: add a page", event } = {}) {
  const eventPath = join(dir, "event.json")
  writeFileSync(
    eventPath,
    event ?? JSON.stringify({ action: "opened", pull_request: { title } }),
  )
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [script, root],
    {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        PATH: process.env.PATH,
        GITHUB_EVENT_PATH: eventPath,
        PRIVATE_NAMES: names,
      },
    },
  )
  const output = stdout + stderr
  assert.doesNotMatch(output, /zorblax|gizmos/i)
  return { status, output }
}

test("a name is found as a whole word, in any case", () => {
  const names = parseNames(NAMES)
  for (const text of [
    "zorblax",
    "the ZORBLAX app",
    "fr.someone.zorblax",
    "fr.someone.zorblax.ZorblaxWidget",
    "ZorblaxWidget",
    "ZORBLAXWidget",
    "openZorblax",
    "HTTPZorblax",
    "zorblax-player",
    "zorblax_player",
    "zorblax2",
    "https://zorblax.example/callback",
    "git@github.com:Acme/Gizmos.git",
  ]) {
    assert.equal(containsName(text, names), true, text)
  }
})

test("a name inside a longer word is not found", () => {
  const names = parseNames(NAMES)
  for (const text of [
    "zorblaxes",
    "prezorblax",
    "PREZORBLAXES",
    "izoRblaxed",
    "gizmos",
    "acme/gizmosphere",
    "bigacme/gizmos",
  ]) {
    assert.equal(containsName(text, names), false, text)
  }
  assert.equal(containsName("blueCat", ["lueca"]), false)
})

test("a whole word is found after the same letters in a longer one", () => {
  assert.equal(containsName("zorblaxes of zorblax", ["zorblax"]), true)
})

test("a character of two UTF-16 units counts as one character", () => {
  for (const [text, found] of [
    ["🌿zorblax🌿", true],
    ["𐐨zorblax", false],
    ["zorblax𐐨", false],
    ["𐐨Zorblax", true],
    ["zorblax𐐀𐐨", true],
    ["ZORBLAX𐐀𐐨", true],
    ["ZORBLAX𐐀𐐀", false],
  ]) {
    assert.equal(containsName(text, ["zorblax"]), found, text)
  }
})

test("the search ends after refusing a name that starts with an emoji", () => {
  track("a.txt", "🌿Labss\n")
  assert.equal(check({ names: "🌿Labs" }).status, 0)
  track("a.txt", "🌿Labss 🌿Labs\n")
  assert.equal(check({ names: "🌿Labs" }).status, 1)
})

test("names are taken literally, whatever the line ending", () => {
  assert.deepEqual(parseNames("one\r\n\n  two \n"), ["one", "two"])
  assert.equal(containsName("axb", ["a.b"]), false)
  assert.equal(containsName("see a.b+c(", ["a.b+c("]), true)
})

test("a repository without a name passes", () => {
  track("src/index.js", "export const answer = 42\n")
  const { status, output } = check()
  assert.equal(status, 0)
  assert.match(output, /No private name found/)
})

test("a name in a file fails with its path and line", () => {
  track("src/index.js", "first\nconst app = 'Zorblax'\nacme/gizmos\n")
  const { status, output } = check()
  assert.equal(status, 1)
  assert.match(output, /^- src\/index\.js, line 2$/m)
  assert.match(output, /^- src\/index\.js, line 3$/m)
})

test("a name in a path fails with the number of the file", () => {
  track("a.txt", "nothing\n")
  track("docs/zorblax/notes.md", "nothing\nabout zorblax\n")
  const { status, output } = check()
  assert.equal(status, 1)
  assert.match(output, /^- the path of file number 2$/m)
  assert.match(output, /^- file number 2, line 2$/m)
})

test("a name in the title fails", () => {
  const { status, output } = check({ title: "feat: port the Zorblax page" })
  assert.equal(status, 1)
  assert.match(output, /^- the pull request's title$/m)
})

test("a link is read as its target's path, without following it", () => {
  const outside = join(dir, "outside.txt")
  writeFileSync(outside, "zorblax\n")
  symlinkSync(outside, join(root, "outside"))
  symlinkSync("../zorblax", join(root, "sibling"))
  track("a.txt", "nothing\n")
  const { status, output } = check()
  assert.equal(status, 1)
  assert.match(output, /^- sibling, line 1$/m)
  assert.doesNotMatch(output, /outside/)
})

test("a path cannot write a line of its own in the log", () => {
  track("a\n::error::b", "zorblax\n")
  const { output } = check()
  assert.match(output, /^- a\?::error::b, line 1$/m)
})

test("without the secret, the check says so and passes", () => {
  track("a.txt", "zorblax\n")
  for (const names of ["", " \n"]) {
    const { status, output } = check({ names })
    assert.equal(status, 0)
    assert.match(output, /nothing was checked/)
  }
})

test("a crash fails without the message of its error", () => {
  const { status, output } = check({ event: "zorblax" })
  assert.equal(status, 1)
  assert.match(output, /could not finish \(SyntaxError\)/)

  track("zorblax.txt", "nothing\n")
  rmSync(join(root, "zorblax.txt"))
  const missing = check()
  assert.equal(missing.status, 1)
  assert.match(missing.output, /could not finish \(ENOENT\)/)
})
