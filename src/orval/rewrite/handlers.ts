import ts from "typescript"

import { matchAddress } from "./address.js"
import type { createAnswers, Names } from "./answers.js"
import type { Generated } from "./client.js"
import type { Edit, Range, Unit } from "./edits.js"
import {
  isResponse,
  readOutcome,
  Refused,
  waysOut,
  type Outcome,
} from "./outcomes.js"
import { findNodes, rangeOf, returnsOf, unwrap } from "./syntax.js"

interface Options {
  checker: ts.TypeChecker
  source: ts.SourceFile
  handlers: Generated[]
  bases: string[]
  names: Names
  edits: Edit[]
  units: Unit[]
  moveAnswer: ReturnType<typeof createAnswers>
}

/** The helpers of answers, from this package. */
export const TESTING = "@lyrolab/frontend-shared/orval/testing"

/** The name this file gives to one of MSW's. */
export const mswName = (source: ts.SourceFile, name: string) =>
  source.statements
    .filter(ts.isImportDeclaration)
    .filter(
      ({ moduleSpecifier }) =>
        ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === "msw",
    )
    .flatMap(({ importClause }) => {
      const named = importClause?.namedBindings
      return named && ts.isNamedImports(named) ? [...named.elements] : []
    })
    .find(
      (specifier) => (specifier.propertyName ?? specifier.name).text === name,
    )?.name.text

/** Whether an expression means the same when the handler is made as when it answers. */
const isConstant = (expression: ts.Expression): boolean => {
  const node = unwrap(expression)
  if (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    ts.isIdentifier(node) ||
    [
      ts.SyntaxKind.TrueKeyword,
      ts.SyntaxKind.FalseKeyword,
      ts.SyntaxKind.NullKeyword,
    ].includes(node.kind)
  )
    return !ts.isIdentifier(node) || /^[A-Z][A-Z\d_]*$/.test(node.text)
  if (ts.isPropertyAccessExpression(node)) return isConstant(node.expression)
  if (ts.isArrayLiteralExpression(node))
    return node.elements.every((element) =>
      isConstant(ts.isSpreadElement(element) ? element.expression : element),
    )
  return (
    ts.isObjectLiteralExpression(node) &&
    node.properties.every((property) =>
      ts.isPropertyAssignment(property)
        ? isConstant(property.initializer)
        : ts.isSpreadAssignment(property)
          ? isConstant(property.expression)
          : ts.isShorthandPropertyAssignment(property) &&
            isConstant(property.name),
    )
  )
}

/** Turns the function of a handler into the argument of a generated one. */
const createRewriteFunction = ({
  checker,
  source,
  names,
  edits,
  moveAnswer,
}: Options) => {
  const http = mswName(source, "http")
  const response = mswName(source, "HttpResponse")

  const answerType = ({ type }: Generated) =>
    type && checker.getTypeFromTypeNode(type)

  return (
    fn: ts.Expression,
    handler: Generated,
    unit: Unit,
  ): (string | Range)[] => {
    const helper = (name: string) => names.use(unit, name, TESTING)
    const isMsw = (node: ts.Node): node is ts.Identifier =>
      ts.isIdentifier(node) && [http, response].includes(node.text)
    if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) {
      const made = checker
        .getTypeAtLocation(fn)
        .getCallSignatures()
        .map((signature) => checker.getAwaitedType(signature.getReturnType()))
      if (
        made.length !== 1 ||
        !made[0] ||
        !isResponse(made[0]) ||
        findNodes(fn, isMsw).length > 0
      )
        throw new Refused(
          `its answer comes from \`${fn.getText().split("(")[0]}\``,
        )
      return [`${helper("respondWith")}(`, rangeOf(fn), ")"]
    }
    const returned = returnsOf(fn)
    const signature = checker.getSignatureFromDeclaration(fn)!
    const type = checker.getAwaitedType(signature.getReturnType())
    const canBeNothing = (one: ts.Type): boolean =>
      one.isUnion()
        ? one.types.some(canBeNothing)
        : Boolean(
            one.flags &
            (ts.TypeFlags.Undefined |
              ts.TypeFlags.Void |
              ts.TypeFlags.Null |
              ts.TypeFlags.Any),
          )
    if (!returned.length || !type || canBeNothing(type))
      throw new Refused("it lets some calls through")
    if (findNodes(fn, ts.isTryStatement).length > 0)
      throw new Refused("it answers from within a `try`")

    const outcomes = returned.flatMap(waysOut).map((node) => ({
      node,
      outcome: readOutcome(checker, response, handler, node),
    }))
    const answered = new Set<ts.Node>(
      outcomes
        .filter(({ outcome }) => outcome.kind !== "made")
        .map(({ node }) => node),
    )
    if (
      findNodes(fn, isMsw).some(
        ({ parent }) => !answered.has(parent) && !answered.has(parent.parent),
      )
    )
      throw new Refused("it makes an answer before it returns it")

    if (outcomes.every(({ outcome }) => outcome.kind === "made"))
      return [`${helper("respondWith")}(`, rangeOf(fn), ")"]

    const only =
      ts.isBlock(fn.body) || outcomes.length > 1 ? null : outcomes[0]!
    const respond = (outcome: Outcome & { kind: "refusal" }) => [
      `${helper("respond")}(`,
      ...outcome.parts,
      ")",
    ]
    if (only?.outcome.kind === "failure") return [helper("networkFailure")]
    if (only?.outcome.kind === "done") return [helper("nothing")]
    if (
      only?.outcome.kind === "refusal" &&
      only.outcome.values.every(isConstant)
    )
      return respond(only.outcome)
    if (only?.outcome.kind === "answer" && isConstant(only.outcome.value)) {
      moveAnswer(only.outcome.value, answerType(handler), unit)
      return [rangeOf(only.outcome.value)]
    }

    for (const { node, outcome } of outcomes) {
      const replace = (at: ts.Node, ...parts: (string | Range)[]) =>
        edits.push({ start: at.getStart(), end: at.getEnd(), parts, unit })
      switch (outcome.kind) {
        case "answer":
          moveAnswer(outcome.value, answerType(handler), unit)
          // A function that returns an object at once holds it in parentheses.
          replace(node, "(", rangeOf(outcome.value), ")")
          break
        case "refusal":
          replace(node, ...respond(outcome), "()")
          break
        case "made":
          replace(
            node,
            `${helper("respond")}(${outcome.isLater ? "await " : ""}`,
            rangeOf(node),
            ")()",
          )
          break
        case "failure":
          replace(node, `${helper("networkFailure")}()`)
          break
        case "done":
          if (ts.isReturnStatement(node.parent))
            replace(
              node.parent,
              ts.isBlock(fn.body) && fn.body.statements.at(-1) === node.parent
                ? ""
                : "return",
            )
          else replace(node, "undefined")
      }
    }
    return [rangeOf(fn)]
  }
}

/** Turns the handlers a file writes into calls of the generated ones. */
export const rewriteHandlers = (options: Options) => {
  const { checker, source, handlers, bases, names, edits, units } = options
  const http = mswName(source, "http")
  const rewriteFunction = createRewriteFunction(options)

  const isHandler = (node: ts.Node): node is ts.CallExpression =>
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.expression.getText() === http

  for (const call of http ? findNodes(source, isHandler) : []) {
    const method = (call.expression as ts.PropertyAccessExpression).name.text
    const [address, resolver, once] = call.arguments
    const unit: Unit = {
      at: call.getStart(),
      what: `${method.toUpperCase()} ${address?.getText() ?? ""}`,
    }
    units.push(unit)
    const before = edits.length
    try {
      if (!address || !resolver) throw new Refused("it has no answer")
      const match = matchAddress(checker, method, address, { handlers, bases })
      if (typeof match === "string") throw new Refused(match)
      const { handler, params, renamed } = match
      if (renamed && /\bparams\b/.test(resolver.getText()))
        throw new Refused(
          `it reads a parameter by another name than the API's, \`${handler.path}\``,
        )
      const answer = rewriteFunction(resolver, handler, unit)
      const name = names.use(unit, handler.name, handler.file)
      edits.push({
        start: call.getStart(),
        end: call.getEnd(),
        unit,
        parts: [
          ...(params.length
            ? [
                `${names.use(unit, "withParams", TESTING)}({ ${params
                  .map(([param, code]) => `${param}: ${code}`)
                  .join(", ")} }, `,
              ]
            : []),
          `${name}(`,
          ...answer,
          ...(once ? [", ", rangeOf(once)] : []),
          params.length ? "))" : ")",
        ],
      })
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      edits.length = before
      unit.refused = error.message
    }
  }
}
