import ts from "typescript"

import type { Generated } from "./client.js"
import type { Unit } from "./edits.js"
import { findNodes, symbolOf } from "./syntax.js"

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

/** Notes an answer made elsewhere: what it says is unknown. */
export const leaveMade = (made: ts.Node, { answers }: Unit) => {
  answers.push({
    at: made.getStart(),
    what: "an answer",
    answers: [],
    refused: "it is made elsewhere, perhaps not from a fixture",
  })
}

/** Whether a call is `respondWith(…)`, or `respond(…)` with a whole answer or the name of one. */
export const takesMade = (
  checker: ts.TypeChecker,
  { expression, arguments: [first, body] }: ts.CallExpression,
) => {
  const name = symbolOf(checker, expression)?.name
  if (name !== "respond" || !first) return name === "respondWith"
  return body
    ? ts.isIdentifier(body) && !(Number(first.getText()) >= 400)
    : !ts.isNumericLiteral(first)
}
