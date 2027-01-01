import ts from "typescript"

import type { Edit, Range, Unit } from "./edits.js"
import { plainValue, type Fixtures } from "./fixtures.js"
import { findNodes, returnsOf, symbolOf, unwrap } from "./syntax.js"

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
const isNamedElsewhere = (source: ts.SourceFile, value: ts.Expression) => {
  if (ts.isStringLiteral(value))
    return value.text !== "" && source.text.split(value.text).length > 2
  if (ts.isNumericLiteral(value))
    return (
      (source.text.match(new RegExp(`\\b${value.text}\\b`, "g")) ?? []).length >
      1
    )
  return false
}

/** The fields an answer gives in plain code, save those the test speaks of again. */
const plainFields = (
  checker: ts.TypeChecker,
  source: ts.SourceFile,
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
      !isNamedElsewhere(source, initializer) &&
      checker.isTypeAssignableTo(
        checker.getTypeAtLocation(initializer),
        checker.getTypeOfSymbol(field),
      )
    )
      plain.set(name.getText(), value)
  }
  return plain
}

/** What the file assigns to a variable after it declares it. */
const assignedTo = (
  checker: ts.TypeChecker,
  declaration: ts.VariableDeclaration,
) =>
  findNodes(declaration.getSourceFile(), ts.isBinaryExpression)
    .filter(
      ({ left, operatorToken }) =>
        operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(left) &&
        symbolOf(checker, left)?.valueDeclaration === declaration,
    )
    .map(({ right }) => right)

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
    const required = model.type
      .getProperties()
      .filter((property) => !isOptional(property))
    const given = checker.getTypeAtLocation(node)
    const missing = required.filter(({ name }) => {
      const field = given.getProperty(name)
      return !field || isOptional(field)
    })
    if (missing.length > 0) {
      unit.refused = `it leaves out ${missing.map(({ name }) => `\`${name}\``).join(", ")} of ${model.name}`
      return
    }

    const isWhole = !node.properties.some(ts.isSpreadAssignment)
    const plain = plainFields(checker, source, node, model.type)
    const fixture = fixtures.get(
      model.name,
      required.map((property) => ({
        name: property.name,
        type: checker.getTypeOfSymbol(property),
      })),
      // `true` and its like are what an answer is about, not what every one has.
      new Map([...plain].filter(([, value]) => /^["'\d]/.test(value))),
      checker,
    )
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
        fixture.fields?.get(name) !== plain.get(name)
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
    for (const property of node.properties) {
      const field =
        property.name && model.type.getProperty(property.name.getText())
      if (field && ts.isPropertyAssignment(property))
        move(property.initializer, checker.getTypeOfSymbol(field), unit, false)
    }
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
    const each = (nodes: readonly ts.Expression[], of: ts.Type | undefined) => {
      for (const one of nodes) move(one, of, within, isAnswer)
    }

    if (ts.isObjectLiteralExpression(node))
      moveObject(node, type, isAnswer, within)
    else if (ts.isArrayLiteralExpression(node))
      for (const element of node.elements)
        if (ts.isSpreadElement(element))
          move(element.expression, type, within, isAnswer)
        else move(element, itemOf(checker, type), within, isAnswer)
    else if (ts.isConditionalExpression(node))
      each([node.whenTrue, node.whenFalse], type)
    else if (ts.isAwaitExpression(node))
      move(node.expression, type, within, isAnswer)
    else if (ts.isBinaryExpression(node)) each([node.left, node.right], type)
    else if (ts.isIdentifier(node)) {
      const declaration = symbolOf(checker, node)?.valueDeclaration
      if (
        declaration?.getSourceFile() !== source ||
        !ts.isVariableDeclaration(declaration)
      )
        return
      if (declaration.initializer)
        move(declaration.initializer, type, within, isAnswer)
      each(assignedTo(checker, declaration), type)
    } else if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression)
      if (ts.isIdentifier(callee)) {
        const declaration = symbolOf(checker, callee)?.valueDeclaration
        if (declaration?.getSourceFile() !== source) return
        const fn =
          ts.isVariableDeclaration(declaration) && declaration.initializer
            ? unwrap(declaration.initializer)
            : declaration
        if (ts.isArrowFunction(fn) || ts.isFunctionDeclaration(fn))
          each(returnsOf(fn), type)
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "map"
      ) {
        const [callback] = node.arguments
        if (callback && ts.isArrowFunction(callback))
          each(returnsOf(callback), itemOf(checker, type))
      }
    }
  }
  return move
}
