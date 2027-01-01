import ts from "typescript"

import { matchAddress } from "./address.js"
import type { createAnswers, Names } from "./answers.js"
import type { Generated } from "./client.js"
import type { Edit, Range, Unit } from "./edits.js"
import { plainValue } from "./fixtures.js"
import { leaveMade, takesMade, type findGenerated } from "./given.js"
import {
  isResponse,
  readOutcome,
  Refused,
  waysOut,
  type Outcome,
} from "./outcomes.js"
import {
  findNodes,
  isInlineFunction,
  isOfMsw,
  rangeOf,
  returnsOf,
  unwrap,
  type findHandlers,
} from "./syntax.js"

interface Options {
  checker: ts.TypeChecker
  /** The calls that make a handler with MSW itself. */
  calls: ReturnType<typeof findHandlers>
  /** The calls of generated handlers. */
  generated: ReturnType<typeof findGenerated>
  handlers: Generated[]
  names: Names
  edits: Edit[]
  units: Unit[]
  moveAnswer: ReturnType<typeof createAnswers>
}

/** The helpers of answers, from this package. */
export const TESTING = "@lyrolab/frontend-shared/orval/testing"

/** Whether an expression means the same when the handler is made as when it answers. */
const isPlain = (expression: ts.Expression) =>
  plainValue(unwrap(expression)) !== undefined

/** Turns the function of a handler into the argument of a generated one. */
const createRewriteFunction = ({
  checker,
  names,
  edits,
  moveAnswer,
}: Options) => {
  const isMsw = (node: ts.Node): node is ts.Node => isOfMsw(checker, node)
  const mswIn = (node: ts.Node) =>
    findNodes(node, isMsw, (inner) => !isMsw(inner))

  return (
    fn: ts.Expression,
    handler: Generated,
    unit: Unit,
  ): (string | Range)[] => {
    const answerType = handler.type && checker.getTypeFromTypeNode(handler.type)
    const helper = (name: string) => names.use(unit, name, TESTING)
    if (!isInlineFunction(fn)) {
      const [made, other] = checker.getTypeAtLocation(fn).getCallSignatures()
      const answer = made && checker.getAwaitedType(made.getReturnType())
      if (other || !answer || !isResponse(answer) || mswIn(fn).length > 0)
        throw new Refused(
          `its answer comes from \`${fn.getText().split("(")[0]}\``,
        )
      leaveMade(fn, unit)
      return [`${helper("respondWith")}(`, rangeOf(fn), ")"]
    }
    const signature = checker.getSignatureFromDeclaration(fn)!
    const type = checker.getAwaitedType(signature.getReturnType())
    if (!type || !isResponse(type))
      throw new Refused("it lets some calls through")
    if (findNodes(fn, ts.isTryStatement).length > 0)
      throw new Refused("it answers from within a `try`")

    const outcomes = returnsOf(fn)
      .flatMap(waysOut)
      .map((node) => ({
        node,
        outcome: readOutcome(checker, handler, node),
      }))
    const isAnswer = (node: ts.Node) =>
      outcomes.some((one) => one.node === node && one.outcome.kind !== "made")
    if (
      mswIn(fn).some(
        ({ parent }) => !isAnswer(parent) && !isAnswer(parent.parent),
      )
    )
      throw new Refused("it makes an answer before it returns it")

    const made = outcomes.find(({ outcome }) => outcome.kind === "made")
    if (made) leaveMade(made.node, unit)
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
    if (only?.outcome.kind === "refusal" && only.outcome.values.every(isPlain))
      return respond(only.outcome)
    if (only?.outcome.kind === "answer" && isPlain(only.outcome.value)) {
      moveAnswer(only.outcome.value, answerType, unit)
      return [rangeOf(only.outcome.value)]
    }

    for (const { node, outcome } of outcomes) {
      const replace = (at: ts.Node, ...parts: (string | Range)[]) =>
        edits.push({ start: at.getStart(), end: at.getEnd(), parts, unit })
      switch (outcome.kind) {
        case "answer":
          moveAnswer(outcome.value, answerType, unit)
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

/**
 * Turns the handlers a file writes into calls of the generated ones. Returns the place of those
 * that are generated already.
 */
export const rewriteHandlers = (options: Options): Edit[] => {
  const { checker, calls, generated, handlers, names, edits, units } = options
  const rewriteFunction = createRewriteFunction(options)
  for (const call of calls) {
    const { expression, arguments: [address, resolver, once] = [] } = call
    const method = ts.isPropertyAccessExpression(expression)
      ? expression.name.text
      : undefined
    const unit: Unit = {
      at: call.getStart(),
      what: `${method?.toUpperCase() ?? expression.getText()} ${address?.getText() ?? ""}`,
      answers: [],
    }
    units.push(unit)
    const before = edits.length
    try {
      if (!method || !ts.isCallExpression(call))
        throw new Refused("it is not written `http.method(…)`")
      if (!address || !resolver) throw new Refused("it has no answer")
      const match = matchAddress(checker, method, address, handlers)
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
  return generated.map(({ call, handler }) => {
    const unit: Unit = {
      at: call.getStart(),
      what: `${handler.method.toUpperCase()} ${handler.path}`,
      answers: [],
    }
    units.push(unit)
    const [given] = call.arguments
    const type = handler.type && checker.getTypeFromTypeNode(handler.type)
    if (given) options.moveAnswer(given, type, unit)
    const made = findNodes(call, ts.isCallExpression).find((inner) =>
      takesMade(checker, inner),
    )
    if (made) leaveMade(made, unit)
    const [start, end] = rangeOf(call)
    return { start, end, parts: [[start, end]], unit }
  })
}
