import { execFileSync } from "node:child_process"
import { lstatSync, readFileSync, readlinkSync } from "node:fs"
import { join, resolve } from "node:path"
import process from "node:process"
import { pathToFileURL } from "node:url"

// Searches the tracked files of a repository, and the title of the pull request being checked,
// for the names listed in PRIVATE_NAMES. The output is public: it says where a name is and never
// contains the name, a matching path, the title or the message of an error.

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

export function containsName(text, names) {
  return names.some((name) => {
    const pattern = new RegExp(escapeForRegExp(name), "giu")
    for (let match; (match = pattern.exec(text));) {
      const end = match.index + match[0].length
      if (isWordEdge(text, match.index) && isWordEdge(text, end)) return true
      const [firstCharacter] = match[0]
      pattern.lastIndex = match.index + firstCharacter.length
    }
    return false
  })
}

function trackedPaths(root) {
  return execFileSync("git", ["-C", root, "ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: Infinity,
    stdio: ["ignore", "pipe", "ignore"],
  })
    .split("\0")
    .filter(Boolean)
}

// A link is read as the path it holds, so that it cannot point the check outside the repository.
function readTracked(path) {
  const stats = lstatSync(path)
  if (stats.isSymbolicLink()) return readlinkSync(path)
  return stats.isFile() ? readFileSync(path, "utf8") : ""
}

const printable = (path) => path.replace(/\p{Cc}/gu, "?")

export function findPrivateNames({ root, title, names }) {
  const places = []
  if (containsName(title, names)) places.push("the pull request's title")

  trackedPaths(root).forEach((path, index) => {
    const isPathPrivate = containsName(path, names)
    const fileNumber = `file number ${index + 1}`
    if (isPathPrivate) places.push(`the path of ${fileNumber}`)

    const text = readTracked(join(root, path))
    if (!containsName(text, names)) return
    const shownPath = isPathPrivate ? fileNumber : printable(path)
    text.split("\n").forEach((line, lineIndex) => {
      if (containsName(line, names)) {
        places.push(`${shownPath}, line ${lineIndex + 1}`)
      }
    })
  })
  return places
}

function pullRequestTitle(eventPath) {
  if (!eventPath) return ""
  const event = JSON.parse(readFileSync(eventPath, "utf8"))
  return event.pull_request?.title ?? ""
}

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
    title: pullRequestTitle(process.env.GITHUB_EVENT_PATH),
    names,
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
