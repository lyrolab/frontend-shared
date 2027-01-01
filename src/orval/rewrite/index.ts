import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import ts from "typescript"

import { lintAnswers } from "../oxlint.js"
import { createAnswers, type Names } from "./answers.js"
import { handlerFiles, readClient } from "./client.js"
import { applyEdits, stands, unitAt, type Edit, type Unit } from "./edits.js"
import { Fixtures } from "./fixtures.js"
import { findGenerated } from "./given.js"
import { rewriteHandlers, TESTING } from "./handlers.js"
import { openProject } from "./project.js"
import { findHandlers, findNodes } from "./syntax.js"

export interface RewriteOptions {
  /** The front end's folder, which holds its `tsconfig.json`. */
  folder: string
  /** The files to rewrite. Default: every file of the project. */
  files?: string[]
  /** The folder of the generated client. */
  client: string
  /** The folder of fake data. */
  fixtures: string
}

export interface RewriteResult {
  /** The files to write, with what they say. */
  files: Map<string, string>
  /** Every handler found. */
  found: Report[]
}

interface Report {
  file: string
  /** Where it was before. */
  line: number
  what: string
  /** Generated with its answer in order, generated with an answer to move yet, or left alone. */
  state: "done" | "answer" | "untouched"
  /** Each answer to move, or why the handler itself is left. */
  reasons: { line: number; why: string }[]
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
  /** The place of each handler that was generated before. */
  generated: Edit[]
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

const errorsOf = (program: ts.Program, file: string) => {
  const source = program.getSourceFile(file)
  return [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source),
  ].filter(({ code }) => !UNUSED.has(code))
}

const writeDraft = (project: ReturnType<typeof openProject>, draft: Draft) => {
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
  const at = source.statements.findLast(ts.isImportDeclaration)?.getEnd() ?? 0
  if (at === 0) lines.push("\n")
  const unit: Unit = { at, what: IMPORTS, answers: [] }
  return applyEdits(source.text, [
    ...edits,
    ...(lines.length ? [{ start: at, end: at, parts: lines, unit }] : []),
  ])
}

/** What became of a handler. */
const report = (
  { file, source }: Draft,
  handler: Unit,
  /** What the lint rule says of its answers. */
  reports: { why: string }[],
): Report => {
  const lineOf = ({ at }: Unit) =>
    source.getLineAndCharacterOfPosition(at).line + 1
  const left = handler.refused
    ? [handler]
    : [...new Set(handler.answers.filter((answer) => !stands(answer)))]
  const reasons = left.map((unit) => ({
    line: lineOf(unit),
    why: unit.refused ?? "a handler that stays as it is shares this answer",
  }))
  if (reasons.length === 0)
    for (const { why } of reports) reasons.push({ line: lineOf(handler), why })
  return {
    file,
    line: lineOf(handler),
    what: handler.what,
    state: handler.refused ? "untouched" : reasons.length ? "answer" : "done",
    reasons,
  }
}

/** Rewrites handwritten MSW handlers as calls of the generated ones. It writes nothing itself. */
export const rewrite = async ({
  folder,
  files,
  client,
  fixtures: fixtureFolder,
}: RewriteOptions): Promise<RewriteResult> => {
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
    const calls = findHandlers(checker, source)
    const generatedCalls = findGenerated(checker, source, handlers)
    if (calls.length + generatedCalls.length === 0) return undefined
    const draft: Draft = {
      file,
      source,
      edits: [],
      generated: [],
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
    const shared = { checker, names, edits: draft.edits }
    const moveAnswer = createAnswers({
      ...shared,
      source,
      client,
      fixtures,
      units: draft.answers,
    })
    draft.generated = rewriteHandlers({
      ...shared,
      calls,
      generated: generatedCalls,
      handlers,
      moveAnswer,
      units: draft.handlers,
    })
    return draft
  }

  const startDrafts = () =>
    (files ?? project.files)
      .filter(
        (file) => !file.startsWith(client) && !file.startsWith(fixtureFolder),
      )
      .flatMap((file) => startDraft(file) ?? [])
  // The first time finds the answers that fixtures are written from, wherever they are.
  startDrafts()
  const drafts = startDrafts()

  // What no longer compiles goes back to what it was, until the rest does.
  for (let changed = drafts; changed.length > 0;) {
    const written = new Map(
      drafts.map((draft) => [draft, writeDraft(project, draft)]),
    )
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
      const { file, edits, handlers: units, answers, imports } = draft
      let hasChanged = false
      for (const { name, file: from, unit } of imports)
        if (broken.has(from) && stands(unit)) {
          unit.refused = `its fixture \`${name}\` would not compile`
          hasChanged = true
        }
      for (const error of errorsOf(next, file)) {
        draft.errors ??= new Set(errorsOf(program, file).map(errorText))
        if (draft.errors.has(errorText(error))) continue
        const broke = unitAt(written.get(draft)!, error.start ?? 0)
        const refused =
          broke && broke.what !== IMPORTS
            ? [broke]
            : (answers.some(stands) ? answers : units).filter(
                (one) => stands(one) && edits.some(({ unit }) => unit === one),
              )
        for (const one of refused)
          one.refused ??= `it would no longer compile: ${errorText(error).split("\n").at(-1)?.trim()}`
        hasChanged ||= refused.length > 0
      }
      return hasChanged
    })
  }

  const result: RewriteResult = { files: new Map(), found: [] }
  const written = drafts.map((draft) =>
    writeDraft(project, {
      ...draft,
      edits: [...draft.edits, ...draft.generated],
    }),
  )
  const lint = await lintAnswers(
    folder,
    drafts.map(({ file }, index) => ({ file, text: written[index]!.text })),
  )
  for (const [index, draft] of drafts.entries()) {
    const { file, source, imports } = draft
    const { text, places } = written[index]!
    if (text !== source.text)
      result.files.set(file, project.withoutUnusedImports(file))
    for (const { file: from, unit } of imports) {
      const fixture = fixtures.written.get(from)
      if (fixture && stands(unit)) result.files.set(from, fixture)
    }
    const own = places.filter(({ unit }) => draft.handlers.includes(unit))
    for (const unit of draft.handlers) {
      const reports = lint[index]!.filter(
        ({ at }) => unitAt({ text, places: own }, at) === unit,
      )
      result.found.push(report(draft, unit, reports))
    }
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
