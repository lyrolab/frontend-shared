import ts from "typescript"

import type { Generated } from "./client.js"
import type { Range } from "./edits.js"
import { rangeOf, unwrap } from "./syntax.js"

const RESPONSES = ["Response", "HttpResponse", "StrictResponse"]

/** What one way out of a handler's function answers. */
export type Outcome =
  | { kind: "answer"; value: ts.Expression }
  | { kind: "refusal"; parts: (string | Range)[]; values: ts.Expression[] }
  | { kind: "failure" }
  | { kind: "done" }
  /** By a helper, now or later. */
  | { kind: "made"; isLater: boolean }

export class Refused extends Error {}

export const isResponse = (type: ts.Type): boolean =>
  type.isUnion()
    ? type.types.every(isResponse)
    : RESPONSES.includes(type.getSymbol()?.name ?? "") ||
      // A call that is never answered.
      Boolean(type.flags & ts.TypeFlags.Never)

const readInit = (init: ts.Expression | undefined) => {
  const fields: Record<string, ts.Expression> = {}
  if (!init) return fields
  const node = unwrap(init)
  if (!ts.isObjectLiteralExpression(node))
    throw new Refused(`its status comes from \`${init.getText()}\``)
  for (const property of node.properties)
    if (ts.isPropertyAssignment(property))
      fields[property.name.getText()] = property.initializer
    else if (ts.isShorthandPropertyAssignment(property))
      fields[property.name.text] = property.name
    else throw new Refused("the status of its answer is not plain to read")
  return fields
}

/** `HttpResponse.json(body, init)`, or `new HttpResponse(body, init)`. */
const readResponse = (
  handler: Generated,
  hasBody: boolean,
  body: ts.Expression | undefined,
  init: ts.Expression | undefined,
): Outcome => {
  const { status, headers, ...others } = readInit(init)
  if (Object.keys(others).length > 0)
    throw new Refused(`its answer sets \`${Object.keys(others)[0]}\``)
  const code = status && Number(status.getText())
  if (status === undefined || (code !== undefined && code < 400)) {
    const given = code ?? 200
    if (given !== handler.status)
      throw new Refused(
        `it answers ${given}, where the API answers ${handler.status}`,
      )
    if (headers) throw new Refused("its answer sets headers")
    if (handler.answer === "other") throw new Refused("it answers a file")
    if (hasBody && handler.answer === "none")
      throw new Refused("it answers a body, where the API describes none")
    if (!hasBody && handler.answer === "json")
      throw new Refused("it answers nothing, where the API describes a body")
    return hasBody && body ? { kind: "answer", value: body } : { kind: "done" }
  }
  const values = [status, body, headers].filter((value) => value !== undefined)
  return {
    kind: "refusal",
    values: values.filter((value) => hasBody || value !== body),
    parts: [
      rangeOf(status),
      ...(hasBody && body ? [", ", rangeOf(body)] : []),
      ...(headers
        ? [
            hasBody ? "" : ", undefined",
            ", { headers: ",
            rangeOf(headers),
            " }",
          ]
        : []),
    ],
  }
}

/** Every way out of an expression, each with the condition that leads to it left in place. */
export const waysOut = (expression: ts.Expression): ts.Expression[] => {
  const node = unwrap(expression)
  return ts.isConditionalExpression(node)
    ? [...waysOut(node.whenTrue), ...waysOut(node.whenFalse)]
    : [node]
}

/** What an expression answers, where `response` is this file's name for `HttpResponse`. */
export const readOutcome = (
  checker: ts.TypeChecker,
  response: string | undefined,
  handler: Generated,
  node: ts.Expression,
): Outcome => {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression)
  ) {
    const { expression, name } = node.expression
    if (expression.getText() === response) {
      const [body, init] = node.arguments
      if (name.text === "error") return { kind: "failure" }
      if (name.text === "json" && body)
        return readResponse(handler, true, body, init)
      throw new Refused(`it answers with \`${node.expression.getText()}\``)
    }
  }
  if (
    ts.isNewExpression(node) &&
    [response, "Response"].includes(node.expression.getText())
  ) {
    const [body, init] = node.arguments ?? []
    if (body && !["null", "undefined"].includes(body.getText()))
      throw new Refused("it answers a text or a file")
    return readResponse(handler, false, undefined, init)
  }
  const type = checker.getTypeAtLocation(node)
  if (isResponse(type)) return { kind: "made", isLater: false }
  const later = checker.getAwaitedType(type)
  if (later && isResponse(later)) return { kind: "made", isLater: true }
  throw new Refused(
    `its answer comes from \`${node.getText().split("\n")[0]}\``,
  )
}
