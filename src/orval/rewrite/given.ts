import ts from "typescript"

import type { createAnswers } from "./answers.js"
import type { Generated } from "./client.js"
import type { Unit } from "./edits.js"
import { waysOut } from "./outcomes.js"
import {
  findNodes,
  isInlineFunction,
  returnsOf,
  symbolOf,
  unwrap,
} from "./syntax.js"

/** The calls of generated handlers that a file holds already. */
export const findGenerated = (
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  handlers: Generated[],
) =>
  findNodes(source, ts.isCallExpression).flatMap((call) => {
    const symbol = symbolOf(checker, call.expression)
    const file = symbol?.valueDeclaration?.getSourceFile().fileName
    const handler = handlers.find(
      (one) => one.name === symbol?.name && one.file === file,
    )
    return handler ? { call, handler } : []
  })

const leave = (answer: ts.Node, refused: string, handler: Unit) => {
  const at = answer.getStart()
  handler.answers.push({ at, what: "an answer", answers: [], refused })
}

/** Notes an answer that a helper makes whole, unless it is plainly a refusal. */
export const leaveMade = (answer: ts.Expression, handler: Unit) => {
  const made = ts.isAwaitExpression(answer) ? answer.expression : answer
  const [name] = made.getText().split("(")
  if (!/\b[45]\d\d\b/.test(made.getText()))
    leave(made, `\`${name}\` makes the whole answer, and may write it`, handler)
}

/** Finds what a generated handler answers, and moves it when it can. */
export const readGiven = (
  checker: ts.TypeChecker,
  moveAnswer: ReturnType<typeof createAnswers>,
  given: ts.Expression,
  type: ts.Type | undefined,
  handler: Unit,
): void => {
  const node = unwrap(given)
  const waysOf = (value: ts.Expression) =>
    isInlineFunction(value) ? returnsOf(value).flatMap(waysOut) : [value]
  if (isInlineFunction(node)) {
    for (const way of waysOf(node))
      readGiven(checker, moveAnswer, way, type, handler)
    return
  }
  // From within a function, it is `respond(…)()`.
  const call =
    ts.isCallExpression(node) && ts.isCallExpression(node.expression)
      ? node.expression
      : node
  const [first, body] = ts.isCallExpression(call) ? call.arguments : []
  const helper =
    first &&
    ts.isCallExpression(call) &&
    symbolOf(checker, call.expression)?.name
  if (helper === "respondWith")
    for (const made of waysOf(first!)) leaveMade(made, handler)
  else if (helper !== "respond") moveAnswer(node, type, handler)
  else if (!ts.isNumericLiteral(first!)) {
    if (!body) leaveMade(first!, handler)
  } else if (
    body &&
    ts.isObjectLiteralExpression(unwrap(body)) &&
    Number(first.text) < 400
  )
    leave(body, "it goes with another status than the usual one", handler)
}
