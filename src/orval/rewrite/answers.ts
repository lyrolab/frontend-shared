import ts from "typescript"

import type { Edit, Range, Unit } from "./edits.js"
import { plainValue, type Fixtures } from "./fixtures.js"
import { assignedTo, returnsOf, symbolOf, unwrap } from "./syntax.js"

export interface Names {
  /** The name this file gives to something it imports. */
  use(unit: Unit, name: string, file: string): string
}

interface Options {
  checker: ts.TypeChecker
  source: ts.SourceFile
  client: string
  fixtures: Fixtures
  names: Names
  edits: Edit[]
  units: Unit[]
}

const isOptional = (symbol: ts.Symbol) =>
  Boolean(symbol.flags & ts.SymbolFlags.Optional)

/** The one model of the generated client a type stands for, whether or not it may be null. */
const modelOf = (checker: ts.TypeChecker, client: string, type: ts.Type) => {
  const one = checker.getNonNullableType(type)
  const symbol = one.aliasSymbol ?? one.getSymbol()
  const isGenerated = symbol?.declarations?.some((declaration) =>
    declaration.getSourceFile().fileName.startsWith(client),
  )
  return symbol && isGenerated && !one.isUnion() && one.getProperties().length
    ? { name: symbol.name, type: one }
    : undefined
}

const itemOf = (checker: ts.TypeChecker, type: ts.Type) =>
  checker.getIndexTypeOfType(
    checker.getNonNullableType(type),
    ts.IndexKind.Number,
  )

/** Whether the test speaks of a value again, so that its answer must keep showing it. */
const isNamedElsewhere = (source: ts.SourceFile, value: ts.Node): boolean =>
  ts.isStringLiteralLike(value) || ts.isNumericLiteral(value)
    ? value.text !== "" && source.text.split(value.text).length > 2
    : (ts.forEachChild(value, (child) => isNamedElsewhere(source, child)) ??
      false)

/** The fields an answer writes out in full, as the model has them. */
const plainFields = (
  checker: ts.TypeChecker,
  node: ts.ObjectLiteralExpression,
  model: ts.Type,
) => {
  const plain = new Map<string, string>()
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property)) continue
    const { name, initializer } = property
    const value = plainValue(initializer)
    const field = model.getProperty(name.getText())
    if (
      value !== undefined &&
      field &&
      checker.isTypeAssignableTo(
        checker.getTypeAtLocation(initializer),
        checker.getTypeOfSymbol(field),
      )
    )
      plain.set(name.getText(), value)
  }
  return plain
}

/** What a value of this file is made from, each with its type. */
const sourcesOf = (
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  node: ts.Expression,
  type: ts.Type,
): [ts.Expression, ts.Type | undefined][] => {
  const all = (nodes: ts.Expression[], of: ts.Type | undefined = type) =>
    nodes.map((one): [ts.Expression, typeof of] => [one, of])
  const declarationOf = (name: ts.Node) => {
    const declaration = symbolOf(checker, name)?.valueDeclaration
    return declaration?.getSourceFile() === source ? declaration : undefined
  }
  if (ts.isConditionalExpression(node))
    return all([node.whenTrue, node.whenFalse])
  if (ts.isBinaryExpression(node)) return all([node.left, node.right])
  if (ts.isAwaitExpression(node)) return all([node.expression])
  if (ts.isArrayLiteralExpression(node))
    return node.elements.flatMap((element) =>
      ts.isSpreadElement(element)
        ? all([element.expression])
        : all([element], itemOf(checker, type)),
    )
  if (ts.isIdentifier(node)) {
    const declaration = declarationOf(node)
    return declaration && ts.isVariableDeclaration(declaration)
      ? all([
          ...(declaration.initializer ? [declaration.initializer] : []),
          ...assignedTo(checker, declaration),
        ])
      : []
  }
  if (!ts.isCallExpression(node)) return []
  const callee = unwrap(node.expression)
  const isMap =
    ts.isPropertyAccessExpression(callee) && callee.name.text === "map"
  const declared = isMap ? node.arguments[0] : declarationOf(callee)
  const fn =
    declared && ts.isVariableDeclaration(declared)
      ? declared.initializer
      : declared
  return fn && (ts.isArrowFunction(fn) || ts.isFunctionDeclaration(fn))
    ? all(returnsOf(fn), isMap ? itemOf(checker, type) : type)
    : []
}

/** A field with the comment above it. */
const withComment = (property: ts.Node): Range => [
  property.getFullStart() +
    (/^\s*/.exec(property.getFullText())?.[0].length ?? 0),
  property.getEnd(),
]

/** Moves the answers a file writes to fixtures. */
export const createAnswers = ({
  checker,
  source,
  client,
  fixtures,
  names,
  edits,
  units,
}: Options) => {
  const seen = new Set<ts.Node>()

  const moveObject = (
    node: ts.ObjectLiteralExpression,
    type: ts.Type,
    isAnswer: boolean,
    within: Unit,
  ) => {
    const model = modelOf(checker, client, type)
    const unit: Unit = {
      at: node.getStart(),
      what: "an answer",
      within,
    }
    // Inside an answer, an object that cannot move is one of its overrides.
    if (isAnswer) units.push(unit)
    if (!model) {
      unit.refused = "the API gives it no single model"
      return
    }
    const moveFields = (into: Unit) => {
      for (const property of node.properties) {
        const field =
          property.name && model.type.getProperty(property.name.getText())
        if (field && ts.isPropertyAssignment(property))
          move(
            property.initializer,
            checker.getTypeOfSymbol(field),
            into,
            false,
          )
      }
    }
    const isWhole = !node.properties.some(ts.isSpreadAssignment)
    const plain = plainFields(checker, node, model.type)
    const fixture = fixtures.get(
      model.name,
      model.type
        .getProperties()
        .filter((property) => !isOptional(property))
        .map(({ name }) => name),
      isWhole ? plain : new Map(),
    )
    if (typeof fixture === "string") {
      unit.refused = fixture
      moveFields(within)
      return
    }
    const given = checker.getTypeAtLocation(node)
    const extra = [...(fixture.fields?.keys() ?? [])].find((name) => {
      const field = given.getProperty(name)
      return !field || isOptional(field)
    })
    if (!fixture.fields || extra) {
      unit.refused = `the fixture \`${fixture.name}\` gives ${extra ? `\`${extra}\`, which this answer leaves out` : "fields this script cannot read"}`
      return
    }

    const kept = node.properties.filter((property) => {
      const name = property.name?.getText()
      return (
        !isWhole ||
        name === undefined ||
        !plain.has(name) ||
        fixture.fields?.get(name) !== plain.get(name) ||
        isNamedElsewhere(source, property)
      )
    })
    const name = names.use(unit, fixture.name, fixture.file)
    edits.push({
      start: node.getStart(),
      end: node.getEnd(),
      unit,
      parts: kept.length
        ? [
            `${name}({ `,
            ...kept.flatMap((property) => [withComment(property), ", "]),
            "})",
          ]
        : [`${name}()`],
    })
    moveFields(unit)
  }

  /** Follows an answer to the objects this file writes for it. */
  const move = (
    expression: ts.Expression,
    type: ts.Type | undefined,
    within: Unit,
    isAnswer = true,
  ): void => {
    const node = unwrap(expression)
    if (!type || seen.has(node)) return
    seen.add(node)
    if (ts.isObjectLiteralExpression(node))
      moveObject(node, type, isAnswer, within)
    else
      for (const [from, fromType] of sourcesOf(checker, source, node, type))
        move(from, fromType, within, isAnswer)
  }
  return move
}
