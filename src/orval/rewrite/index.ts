import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import ts from "typescript"

import { createAnswers, type Names } from "./answers.js"
import { handlerFiles, readClient } from "./client.js"
import { applyEdits, stands, unitAt, type Edit, type Unit } from "./edits.js"
import { Fixtures } from "./fixtures.js"
import { mswName, rewriteHandlers, TESTING } from "./handlers.js"
import { openProject } from "./project.js"
import { findNodes } from "./syntax.js"

export interface RewriteOptions {
  /** The front end's folder, which holds its `tsconfig.json`. */
  folder: string
  /** The files to rewrite. Default: every file of the project. */
  files?: string[]
  /** The folder of the generated client. */
  client: string
  /** The folder of fake data. */
  fixtures: string
  /** What comes before the paths of the API's description, in the addresses of handlers. */
  bases: string[]
}

export interface RewriteResult {
  /** The files to write, with what they say. */
  files: Map<string, string>
  /** Every handler and answer found, with the reason of each one left alone. */
  found: {
    file: string
    line: number
    kind: "handler" | "answer"
    what: string
    refused?: string
  }[]
}

interface Import {
  name: string
  alias: string
  file: string
  unit: Unit
}

interface Draft {
  file: string
  source: ts.SourceFile
  edits: Edit[]
  handlers: Unit[]
  answers: Unit[]
  imports: Import[]
  /** The type errors the file had before, once one shows up. */
  errors?: Set<string>
}

const IMPORTS = "its imports"

const UNUSED = new Set([6133, 6192, 6196, 6198])

const errorText = ({ messageText }: ts.Diagnostic) =>
  ts.flattenDiagnosticMessageText(messageText, "\n")

/** The end of a chain of reasons, which names the field at fault. */
const errorReason = ({ messageText }: ts.Diagnostic) => {
  let reason = messageText
  while (typeof reason !== "string" && reason.next?.[0]) reason = reason.next[0]
  return typeof reason === "string" ? reason : reason.messageText
}

const errorsOf = (program: ts.Program, file: string) => {
  const source = program.getSourceFile(file)
  return [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source),
  ].filter(({ code }) => !UNUSED.has(code))
}

/** Removes the imports a rewritten file no longer uses, leaving aside those it never did. */
const dropUnused = (file: string, before: ts.SourceFile, text: string) => {
  const isName = (node: ts.Node): node is ts.Identifier =>
    ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent)
  const namesOf = (source: ts.SourceFile) =>
    new Set(findNodes(source, isName).map((node) => node.text))
  const after = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const [used, known] = [namesOf(after), namesOf(before)]
  let result = text
  for (const statement of after.statements
    .filter(ts.isImportDeclaration)
    .toReversed()) {
    const named = statement.importClause?.namedBindings
    if (!named || !ts.isNamedImports(named)) continue
    const kept = named.elements.filter(
      ({ name }) => used.has(name.text) || !known.has(name.text),
    )
    if (kept.length === named.elements.length) continue
    const isGone = kept.length === 0 && !statement.importClause?.name
    result = isGone
      ? result.slice(0, statement.getStart()) +
        result.slice(statement.getEnd()).replace(/^\r?\n/, "")
      : `${result.slice(0, named.getStart())}{ ${kept.map((one) => one.getText()).join(", ")} }${result.slice(named.getEnd())}`
  }
  return result
}

/** Rewrites handwritten MSW handlers as calls of the generated ones. It writes nothing itself. */
export const rewrite = ({
  folder,
  files,
  client,
  fixtures: fixtureFolder,
  bases,
}: RewriteOptions): RewriteResult => {
  const generated = existsSync(client) ? handlerFiles(client) : []
  if (generated.length === 0)
    throw new Error(`${client} holds no generated handler. Run orval first.`)
  const project = openProject(folder, [...generated, ...(files ?? [])])
  const program = project.compile()
  const checker = program.getTypeChecker()
  const handlers = readClient(program, generated)
  const model = join(client, "model/index.ts")
  const fixtures = new Fixtures(
    fixtureFolder,
    project.specifier(join(fixtureFolder, "any.ts"), model),
  )

  const startDraft = (file: string): Draft | undefined => {
    const source = program.getSourceFile(file)
    if (!source) throw new Error(`${file} is not in the project`)
    if (!mswName(source, "http")) return undefined
    const draft: Draft = {
      file,
      source,
      edits: [],
      handlers: [],
      answers: [],
      imports: [],
    }
    const taken = new Set(
      findNodes(source, ts.isIdentifier).map(({ text }) => text),
    )
    const names: Names = {
      use: (unit, name, from) => {
        const known = draft.imports.find(
          (one) => one.name === name && one.file === from,
        )
        const alias =
          known?.alias ?? (taken.has(name) ? `${name}Fixture` : name)
        draft.imports.push({ name, alias, file: from, unit })
        return alias
      },
    }
    const shared = { checker, source, names, edits: draft.edits }
    const moveAnswer = createAnswers({
      ...shared,
      client,
      fixtures,
      units: draft.answers,
    })
    rewriteHandlers({
      ...shared,
      handlers,
      bases,
      moveAnswer,
      units: draft.handlers,
    })
    return draft
  }

  const write = (draft: Draft) => {
    const { file, source, edits, imports } = draft
    const byFile = new Map<string, Set<string>>()
    for (const { name, alias, file: from, unit } of imports)
      if (stands(unit))
        byFile.set(
          from,
          (byFile.get(from) ?? new Set()).add(
            name === alias ? name : `${name} as ${alias}`,
          ),
        )
    const lines = [...byFile].map(([from, specifiers]) => {
      const specifier = from === TESTING ? from : project.specifier(file, from)
      return `\nimport { ${[...specifiers].join(", ")} } from "${specifier}"`
    })
    const at = source.statements.findLast(ts.isImportDeclaration)!.getEnd()
    const unit: Unit = { at, what: IMPORTS }
    return applyEdits(source.text, [
      ...edits,
      ...(lines.length ? [{ start: at, end: at, parts: lines, unit }] : []),
    ])
  }

  const drafts = (files ?? project.files)
    .filter(
      (file) => !file.startsWith(client) && !file.startsWith(fixtureFolder),
    )
    .flatMap((file) => startDraft(file) ?? [])

  // What no longer compiles goes back to what it was, until the rest does.
  for (let changed = drafts; changed.length > 0;) {
    const written = new Map(drafts.map((draft) => [draft, write(draft)]))
    const next = project.compile(
      new Map([
        ...fixtures.written,
        ...drafts.map(
          (draft) => [draft.file, written.get(draft)!.text] as const,
        ),
      ]),
    )
    const broken = new Set(
      [...fixtures.written.keys()].filter(
        (fixture) => errorsOf(next, fixture).length > 0,
      ),
    )
    changed = changed.filter((draft) => {
      const { file, handlers: units, answers, imports } = draft
      let hasChanged = false
      for (const { name, file: from, unit } of imports)
        if (broken.has(from) && stands(unit)) {
          unit.refused = `its fixture \`${name}\` would not compile`
          hasChanged = true
        }
      for (const error of errorsOf(next, file)) {
        draft.errors ??= new Set(errorsOf(program, file).map(errorText))
        if (draft.errors.has(errorText(error))) continue
        const unit = unitAt(written.get(draft)!, error.start ?? 0)
        const refused =
          unit && unit.what !== IMPORTS
            ? [unit]
            : (answers.some(stands) ? answers : units).filter(stands)
        for (const one of refused)
          one.refused ??= `it would no longer compile: ${errorReason(error)}`
        hasChanged ||= refused.length > 0
      }
      return hasChanged
    })
  }

  const result: RewriteResult = { files: new Map(), found: [] }
  for (const draft of drafts) {
    const { file, source, imports } = draft
    const { text } = write(draft)
    if (text !== source.text)
      result.files.set(file, dropUnused(file, source, text))
    for (const { file: from, unit } of imports) {
      const fixture = fixtures.written.get(from)
      if (fixture && stands(unit)) result.files.set(from, fixture)
    }
    for (const kind of ["handler", "answer"] as const)
      for (const { at, what, refused, within } of draft[`${kind}s`])
        if (!within || stands(within))
          result.found.push({
            file,
            kind,
            what,
            refused,
            line: source.getLineAndCharacterOfPosition(at).line + 1,
          })
  }
  return result
}

export const writeFiles = (files: RewriteResult["files"]) => {
  for (const [file, text] of files) {
    if (existsSync(file) && readFileSync(file, "utf8") === text) continue
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
}
