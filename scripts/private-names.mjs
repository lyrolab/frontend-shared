import { execFileSync } from "node:child_process"
import { lstatSync, readFileSync, readlinkSync } from "node:fs"
import { join, resolve } from "node:path"
import process from "node:process"
import { pathToFileURL } from "node:url"

// Searches the tracked files of a repository, and the title and commits of the pull request or the
// push being checked, for the names listed in PRIVATE_NAMES. The output is public: it says where a
// name is and never contains the name, a matching path, the title, anything written in a commit or
// the message of an error.

const isLetter = (character) => /\p{L}/u.test(character)
const isUpper = (character) => /\p{Lu}/u.test(character)
const isLower = (character) => /\p{Ll}/u.test(character)

// A word is a run of letters, and a capital starts a new one: "FooWidget", "fooWidget" and
// "FOOWidget" are two words each. Anything that is not a letter separates words.
function isWordEdge(text, index) {
  // A character takes one or two UTF-16 units.
  const before =
    Array.from(text.slice(Math.max(0, index - 2), index)).at(-1) ?? ""
  const [after = "", following = ""] = text.slice(index, index + 4)
  if (!isLetter(before) || !isLetter(after)) return true
  if (!isUpper(after)) return false
  return isLower(before) || isLower(following)
}

const escapeForRegExp = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")

export function parseNames(list = "") {
  return list
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function* occurrences(text, name) {
  const pattern = new RegExp(escapeForRegExp(name), "giu")
  for (let match; (match = pattern.exec(text));) {
    const start = match.index
    const end = start + match[0].length
    if (isWordEdge(text, start) && isWordEdge(text, end)) yield { start, end }
    const [firstCharacter] = match[0]
    pattern.lastIndex = start + firstCharacter.length
  }
}

// An allowed name covers only its own characters: a longer name around it, or one beside it, is
// still found.
export function containsName(text, names, allowed = []) {
  let allowedPlaces
  const isAllowed = ({ start, end }) => {
    allowedPlaces ??= allowed.flatMap((name) => [...occurrences(text, name)])
    return allowedPlaces.some(
      (place) => place.start <= start && end <= place.end,
    )
  }
  return names.some((name) => {
    for (const place of occurrences(text, name)) {
      if (!isAllowed(place)) return true
    }
    return false
  })
}

export function allowedNames({ repository = "", extra }) {
  return [repository, repository.split("/").at(-1), ...parseNames(extra)]
    .filter(Boolean)
    .flatMap((name) => [name, `@${name}`])
}

function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: Infinity,
    stdio: ["ignore", "pipe", "ignore"],
    // A missing object is an error, never a request to the remote.
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  })
}

const trackedPaths = (root) =>
  git(root, "ls-files", "-z").split("\0").filter(Boolean)

function hasCommit(root, revision) {
  try {
    git(root, "cat-file", "-e", `${revision}^{commit}`)
    return true
  } catch {
    return false
  }
}

const remoteBranch = (name) => `refs/remotes/origin/${name}`

// The commits to check are those of `tip` that none of `known` has.
function commitRange(event) {
  if (event.pull_request) {
    const { base, head } = event.pull_request
    if (!base || !head) return undefined
    // The branch too: the event may hold an old commit of it.
    return { tip: head.sha, known: [base.sha, remoteBranch(base.ref)] }
  }
  if (!event.after) return undefined
  const defaultBranch = event.repository?.default_branch
  const isDefaultBranch = event.ref === `refs/heads/${defaultBranch}`
  return {
    tip: event.after,
    known: isDefaultBranch
      ? [event.before]
      : [event.before, remoteBranch(defaultBranch)],
  }
}

function readCommits(root, { tip, known }) {
  const isShallow =
    git(root, "rev-parse", "--is-shallow-repository").trim() === "true"
  if (isShallow || !hasCommit(root, tip)) {
    throw Object.assign(new Error(), { code: "INCOMPLETE_HISTORY" })
  }
  // A new branch has no commit before the push, and a rewritten one has lost it: leaving it out
  // checks more commits, never fewer.
  const present = known.filter((revision) => hasCommit(root, revision))
  return git(
    root,
    "log",
    "-z",
    "--format=tformat:%H%n%an%n%ae%n%cn%n%ce%n%B",
    tip,
    "--not",
    ...present,
    "--",
  )
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const [
        sha,
        authorName,
        authorEmail,
        committerName,
        committerEmail,
        ...message
      ] = record.split("\n")
      return {
        sha,
        message,
        people: {
          "the author's name": authorName,
          "the author's email": authorEmail,
          "the committer's name": committerName,
          "the committer's email": committerEmail,
        },
      }
    })
}

// A link is read as the path it holds, so that it cannot point the check outside the repository.
function readTracked(path) {
  const stats = lstatSync(path)
  if (stats.isSymbolicLink()) return readlinkSync(path)
  return stats.isFile() ? readFileSync(path, "utf8") : ""
}

const printable = (path) => path.replace(/\p{Cc}/gu, "?")

export function findPrivateNames({ root, event, names, allowed }) {
  const places = []
  const isPrivate = (text) => containsName(text, names, allowed)
  if (isPrivate(event.pull_request?.title ?? "")) {
    places.push("the pull request's title")
  }

  const range = commitRange(event)
  for (const { sha, people, message } of range
    ? readCommits(root, range)
    : []) {
    for (const [field, value] of Object.entries(people)) {
      if (isPrivate(value)) places.push(`commit ${sha}, ${field}`)
    }
    message.forEach((line, index) => {
      if (isPrivate(line)) {
        places.push(`commit ${sha}, line ${index + 1} of the message`)
      }
    })
  }

  trackedPaths(root).forEach((path, index) => {
    const isPathPrivate = isPrivate(path)
    const fileNumber = `file number ${index + 1}`
    if (isPathPrivate) places.push(`the path of ${fileNumber}`)

    const text = readTracked(join(root, path))
    if (!isPrivate(text)) return
    const shownPath = isPathPrivate ? fileNumber : printable(path)
    text.split("\n").forEach((line, lineIndex) => {
      if (isPrivate(line)) {
        places.push(`${shownPath}, line ${lineIndex + 1}`)
      }
    })
  })
  return places
}

const readEvent = (path) => (path ? JSON.parse(readFileSync(path, "utf8")) : {})

function main() {
  const names = parseNames(process.env.PRIVATE_NAMES)
  if (names.length === 0) {
    console.log(
      "::notice::PRIVATE_NAMES is not available to this run: nothing was checked.",
    )
    return
  }

  const places = findPrivateNames({
    root: resolve(process.argv[2] ?? "."),
    event: readEvent(process.env.GITHUB_EVENT_PATH),
    names,
    allowed: allowedNames({
      repository: process.env.GITHUB_REPOSITORY,
      extra: process.env.ALLOWED_NAMES,
    }),
  })
  if (places.length === 0) {
    console.log("No private name found.")
    return
  }

  console.log("Private names found in:")
  for (const place of places) console.log(`- ${place}`)
  console.log(
    "File number N is the one that `git ls-files | sed -n Np` prints in the checked commit.",
  )
  process.exitCode = 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main()
  } catch (error) {
    console.log(
      `The check could not finish (${error?.code ?? error?.constructor?.name}).`,
    )
    process.exitCode = 1
  }
}
