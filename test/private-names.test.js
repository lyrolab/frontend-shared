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

import {
  allowedNames,
  containsName,
  parseNames,
} from "../scripts/private-names.mjs"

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

const SOMEONE = { name: "Someone", email: "someone@example.com" }

function git(...args) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim()
}

function commit(message, { author = SOMEONE, committer = SOMEONE } = {}) {
  const tree = git("write-tree")
  const parent = spawnSync(
    "git",
    ["-C", root, "rev-parse", "-q", "--verify", "HEAD"],
    {
      encoding: "utf8",
    },
  ).stdout.trim()
  const sha = execFileSync(
    "git",
    ["-C", root, "commit-tree", tree, ...(parent ? ["-p", parent] : [])],
    {
      encoding: "utf8",
      input: message,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_COMMITTER_NAME: committer.name,
        GIT_COMMITTER_EMAIL: committer.email,
      },
    },
  ).trim()
  git("update-ref", "HEAD", sha)
  return sha
}

const publish = (branch, sha) =>
  git("update-ref", `refs/remotes/origin/${branch}`, sha)

const pullRequest = (base, head, title = "feat: add a page") => ({
  name: "pull_request",
  payload: {
    pull_request: {
      title,
      base: { sha: base, ref: "main" },
      head: { sha: head },
    },
  },
})

const NO_COMMIT = "0".repeat(40)

const push = (before, after, branch = "main") => ({
  name: "push",
  payload: {
    ref: `refs/heads/${branch}`,
    before,
    after,
    repository: { default_branch: "main" },
  },
})

function check({
  names = NAMES,
  title,
  event,
  repository = "someone/website",
  allowed = "",
  directory = root,
} = {}) {
  if (!event) {
    const head = commit("chore: a commit")
    event = pullRequest(head, head, title)
  }
  const eventPath = join(dir, "event.json")
  writeFileSync(
    eventPath,
    typeof event.payload === "string"
      ? event.payload
      : JSON.stringify(event.payload),
  )
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [script, directory],
    {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        PATH: process.env.PATH,
        GITHUB_EVENT_NAME: event.name,
        GITHUB_EVENT_PATH: eventPath,
        PRIVATE_NAMES: names,
        GITHUB_REPOSITORY: repository,
        ALLOWED_NAMES: allowed,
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
    assert.match(output, /^::warning::.*nothing was checked/m)
  }
})

test("a crash fails without the message of its error", () => {
  const { status, output } = check({
    event: { name: "push", payload: "{zorblax" },
  })
  assert.equal(status, 1)
  assert.match(output, /could not finish \(SyntaxError\)/)

  track("zorblax.txt", "nothing\n")
  rmSync(join(root, "zorblax.txt"))
  const missing = check()
  assert.equal(missing.status, 1)
  assert.match(missing.output, /could not finish \(ENOENT\)/)
})

test("a repository may use its own name, in any case and as a scope", () => {
  const names = ["zorblax", "@zorblax", "acme/zorblax"]
  const allowed = allowedNames({ repository: "Acme/Zorblax" })
  for (const text of [
    "zorblax",
    "ZORBLAX",
    "ZorblaxWidget",
    "@zorblax/ui",
    "https://github.com/acme/zorblax",
  ]) {
    assert.equal(containsName(text, names), true, text)
    assert.equal(containsName(text, names, allowed), false, text)
  }
})

test("an allowed name covers only its own characters", () => {
  const names = [
    "zorblax",
    "gizmos",
    "zorblax/gizmos",
    "zorblax-studio",
    "jane@zorblax.example",
  ]
  const allowed = allowedNames({ repository: "acme/zorblax" })
  for (const text of [
    "zorblax gizmos",
    "ZorblaxGizmos",
    "@zorblax/gizmos",
    "zorblax-studio",
    "jane@zorblax.example",
  ]) {
    assert.equal(containsName(text, names, allowed), true, text)
  }
  assert.equal(
    containsName("zorblax/gizmos", ["zorblax/gizmos"], allowed),
    true,
  )
})

test("a listed name is allowed inside the repository's name, not alone", () => {
  const allowed = allowedNames({ repository: "acme/zorblax-web" })
  assert.equal(containsName("zorblax-web", ["zorblax"], allowed), false)
  assert.equal(containsName("zorblax-website", ["zorblax"], allowed), true)
  assert.equal(containsName("zorblax", ["zorblax"], allowed), true)
})

test("the check allows the repository's name and the extra names", () => {
  track("zorblax/index.js", "import '@zorblax/ui'\n")
  const title = "feat: port Zorblax"
  assert.equal(check({ title }).status, 1)
  assert.equal(check({ title, repository: "someone/Zorblax" }).status, 0)
  assert.equal(check({ title, allowed: "other\n Zorblax \n" }).status, 0)
  track("b.txt", "acme/gizmos\n")
  const { status, output } = check({ title, repository: "someone/zorblax" })
  assert.equal(status, 1)
  assert.match(output, /^- b\.txt, line 1$/m)
})

test("each field of a pull request's commits is checked", () => {
  const base = commit("first")
  const named = commit("feat: one\n\nFor Zorblax.\n", {
    author: { name: "Zorblax Team", email: "a@example.com" },
    committer: { name: "Someone", email: "jane@gizmos.example" },
  })
  const addressed = commit("feat: two", {
    author: { name: "Someone", email: "Jane@Gizmos.example" },
    committer: { name: "zorblax", email: "b@example.com" },
  })
  const { status, output } = check({
    names: "zorblax\njane@gizmos.example",
    event: pullRequest(base, addressed),
  })
  assert.equal(status, 1)
  assert.deepEqual(output.match(/^- .*$/gm), [
    `- commit ${addressed}, the author's email`,
    `- commit ${addressed}, the committer's name`,
    `- commit ${named}, the author's name`,
    `- commit ${named}, the committer's email`,
    `- commit ${named}, line 3 of the message`,
  ])
  assert.doesNotMatch(output, /jane|team/i)
})

test("an allowed name is allowed in commits", () => {
  const base = commit("first")
  const head = commit("feat: zorblax")
  const event = pullRequest(base, head)
  assert.equal(check({ event }).status, 1)
  assert.equal(check({ event, allowed: "zorblax" }).status, 0)
})

test("commits stay checked after the default branch receives them", () => {
  const base = commit("first")
  const named = commit("feat: zorblax")
  const head = commit("feat: a page")
  publish("main", head)
  for (const event of [pullRequest(base, head), push(base, head, "page")]) {
    const { status, output } = check({ event })
    assert.equal(status, 1)
    assert.match(output, new RegExp(`^- commit ${named}, line 1 of`, "m"))
  }
})

test("an event without its title or commits fails", () => {
  const head = commit("first")
  const without = (event, remove) => {
    const copy = structuredClone(event)
    remove(copy.payload)
    return copy
  }
  const opened = pullRequest(head, head)
  const pushed = push(head, head)
  for (const event of [opened, pushed]) {
    assert.equal(check({ event }).status, 0)
  }
  for (const event of [
    { name: "pull_request", payload: {} },
    { name: "push", payload: {} },
    without(opened, (payload) => delete payload.pull_request.title),
    without(opened, (payload) => delete payload.pull_request.head),
    without(opened, (payload) => delete payload.pull_request.head.sha),
    without(opened, (payload) => delete payload.pull_request.base),
    without(pushed, (payload) => delete payload.ref),
    without(pushed, (payload) => delete payload.before),
    without(pushed, (payload) => delete payload.after),
    without(pushed, (payload) => delete payload.repository),
  ]) {
    const { status, output } = check({ event })
    assert.equal(status, 1, JSON.stringify(event))
    assert.match(output, /could not finish \(INCOMPLETE_EVENT\)/)
  }
})

test("a push is checked from the commit before it", () => {
  const old = commit("feat: zorblax")
  const before = commit("second")
  const clean = commit("third")
  const named = commit("feat: zorblax again")
  publish("main", named)
  assert.equal(check({ event: push(before, clean) }).status, 0)
  const { status, output } = check({ event: push(before, named) })
  assert.equal(status, 1)
  assert.match(output, new RegExp(`^- commit ${named}, line 1 of`, "m"))
  assert.doesNotMatch(output, new RegExp(old))
})

test("a new or rewritten branch is checked from the default branch", () => {
  const old = commit("feat: zorblax")
  publish("main", old)
  const clean = commit("second")
  const named = commit("feat: zorblax again")
  for (const before of [NO_COMMIT, "1".repeat(40)]) {
    assert.equal(check({ event: push(before, clean, "page") }).status, 0)
    const { status, output } = check({ event: push(before, named, "page") })
    assert.equal(status, 1)
    assert.match(output, new RegExp(named))
    assert.doesNotMatch(output, new RegExp(old))
  }
})

test("a new or rewritten default branch is checked from its first commit", () => {
  const old = commit("feat: zorblax")
  const head = commit("second")
  publish("main", head)
  for (const before of [NO_COMMIT, "1".repeat(40)]) {
    const { status, output } = check({ event: push(before, head) })
    assert.equal(status, 1)
    assert.match(output, new RegExp(old))
  }
})

test("a history that misses commits fails, and is not needed without one", () => {
  const base = commit("first")
  const middle = commit("feat: zorblax")
  const head = commit("third")
  const shallow = join(dir, "shallow")
  execFileSync("git", ["clone", "-q", "--depth=1", `file://${root}`, shallow])
  for (const event of [pullRequest(base, head), push(middle, head)]) {
    const { status, output } = check({ event, directory: shallow })
    assert.equal(status, 1)
    assert.match(output, /could not finish \(INCOMPLETE_HISTORY\)/)
  }
  const scheduled = { name: "schedule", payload: {} }
  assert.equal(check({ event: scheduled, directory: shallow }).status, 0)

  const unknown = "1".repeat(40)
  for (const event of [
    pullRequest(base, unknown),
    pullRequest(unknown, head),
    push(base, unknown),
  ]) {
    const { status, output } = check({ event })
    assert.equal(status, 1)
    assert.match(output, /could not finish \(INCOMPLETE_HISTORY\)/)
  }
})
