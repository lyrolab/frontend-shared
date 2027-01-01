import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"

import { unwrap } from "./syntax.js"

export interface Fixture {
  name: string
  file: string
  /** The fields it gives by itself, with their code where it is plain. Unknown for some. */
  fields: Map<string, string | undefined> | undefined
}

/** The file's own text for a value as plain as a string or a number. */
export const plainValue = (node: ts.Expression): string | undefined =>
  ts.isStringLiteral(node) ||
  ts.isNumericLiteral(node) ||
  [
    ts.SyntaxKind.TrueKeyword,
    ts.SyntaxKind.FalseKeyword,
    ts.SyntaxKind.NullKeyword,
  ].includes(node.kind) ||
  (ts.isArrayLiteralExpression(node) && node.elements.length === 0)
    ? node.getText()
    : undefined

/** What `(overrides) => ({ …, ...overrides })` gives by itself; nothing for another shape. */
const readFields = (fn: ts.Node) => {
  if (!ts.isArrowFunction(fn) || ts.isBlock(fn.body)) return undefined
  const body = unwrap(fn.body)
  if (!ts.isObjectLiteralExpression(body)) return undefined
  const fields = new Map<string, string | undefined>()
  for (const [index, property] of body.properties.entries()) {
    if (ts.isSpreadAssignment(property)) {
      if (index < body.properties.length - 1) return undefined
    } else if (!property.name || ts.isComputedPropertyName(property.name))
      return undefined
    else
      fields.set(
        property.name.text,
        ts.isPropertyAssignment(property)
          ? plainValue(property.initializer)
          : undefined,
      )
  }
  return fields
}

const codeKey = (name: string) =>
  /^[\w$]+$/.test(name) ? name : JSON.stringify(name)

const lowerFirst = (name: string) => name[0]!.toLowerCase() + name.slice(1)

/** The fixtures of a project, by the name of the model each one makes. */
export class Fixtures {
  readonly known = new Map<string, Fixture>()
  /** The files to write, with what they say. */
  readonly written = new Map<string, string>()

  constructor(
    private readonly folder: string,
    /** How a file of the folder imports a model. */
    private readonly modelSpecifier: string,
  ) {
    for (const name of existsSync(folder)
      ? readdirSync(folder, { recursive: true, encoding: "utf8" })
      : [])
      if (/\.tsx?$/.test(name)) this.read(join(folder, name))
  }

  /** A fixture is an exported function that says it returns a model, and takes its overrides. */
  private read(file: string) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    )
    for (const statement of source.statements) {
      const isExported =
        ts.canHaveModifiers(statement) &&
        ts
          .getModifiers(statement)
          ?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)
      if (!isExported) continue
      const declaration = ts.isVariableStatement(statement)
        ? statement.declarationList.declarations[0]
        : statement
      if (!declaration) continue
      const fn = ts.isVariableDeclaration(declaration)
        ? declaration.initializer
        : declaration
      if (!fn || (!ts.isArrowFunction(fn) && !ts.isFunctionDeclaration(fn)))
        continue
      const model = fn.type?.getText()
      const [overrides, more] = fn.parameters
      if (model && !more && overrides?.type?.getText() === `Partial<${model}>`)
        this.known.set(model, {
          name: (declaration as ts.VariableDeclaration).name.getText(),
          file,
          fields: readFields(fn),
        })
    }
  }

  /** The fixture of a model, written from the fields of its first answer when there is none. */
  get(
    model: string,
    fields: { name: string; type: ts.Type }[],
    seeds: Map<string, string>,
    checker: ts.TypeChecker,
  ): Fixture {
    const known = this.known.get(model)
    if (known) return known
    const name = lowerFirst(model.replace(/(Response)?Dto$|Response$/, ""))
    const defaults = new Map<string, string>(
      fields.map(
        ({ name: field, type }) =>
          [
            field,
            seeds.get(field) ?? this.plainest(field, type, checker),
          ] as const,
      ),
    )
    const file = join(this.folder, `${name}.ts`)
    const fixture = { name, file, fields: defaults }
    this.known.set(model, fixture)
    this.written.set(
      file,
      `import type { ${model} } from "${this.modelSpecifier}"

export const ${name} = (overrides: Partial<${model}> = {}): ${model} => ({
${[...defaults].map(([field, value]) => `  ${codeKey(field)}: ${value},\n`).join("")}  ...overrides,
})
`,
    )
    return fixture
  }

  /** The simplest value of a type. */
  private plainest(
    field: string,
    type: ts.Type,
    checker: ts.TypeChecker,
  ): string {
    const types = type.isUnion() ? type.types : [type]
    const has = (flag: ts.TypeFlags) => types.some((one) => one.flags & flag)
    if (has(ts.TypeFlags.Null)) return "null"
    if (has(ts.TypeFlags.BooleanLike)) return "false"
    const literal = types.find(
      (one) => one.isStringLiteral() || one.isNumberLiteral(),
    ) as ts.LiteralType | undefined
    if (literal) return JSON.stringify(literal.value)
    if (has(ts.TypeFlags.NumberLike)) return "0"
    if (has(ts.TypeFlags.StringLike))
      return JSON.stringify(
        /(At|Date)$/.test(field) ? "2026-01-01T00:00:00.000Z" : field,
      )
    if (checker.isArrayType(types[0]!)) return "[]"
    const nested = types[0]!.getProperties()
    return `{ ${nested
      .filter(({ flags }) => !(flags & ts.SymbolFlags.Optional))
      .map(
        (property) =>
          `${codeKey(property.name)}: ${this.plainest(property.name, checker.getTypeOfSymbol(property), checker)}`,
      )
      .join(", ")} }`
  }
}
