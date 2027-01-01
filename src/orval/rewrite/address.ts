import ts from "typescript"

import type { Generated } from "./client.js"
import { symbolOf, unwrap } from "./syntax.js"

/** An address in pieces: what is known of it, and the expressions that fill the rest. */
type Piece = string | ts.Expression

/** What a constant, or a property of one, was written as. */
const initializerOf = (checker: ts.TypeChecker, node: ts.Expression) => {
  const declaration = symbolOf(checker, node)?.valueDeclaration
  if (!declaration) return undefined
  if (ts.isVariableDeclaration(declaration))
    return ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const
      ? declaration.initializer
      : undefined
  return ts.isPropertyAssignment(declaration)
    ? declaration.initializer
    : undefined
}

const readPieces = (checker: ts.TypeChecker, node: ts.Expression): Piece[] => {
  const value = unwrap(node)
  if (ts.isStringLiteralLike(value)) return [value.text]
  if (ts.isTemplateExpression(value))
    return [
      value.head.text,
      ...value.templateSpans.flatMap(({ expression, literal }) => [
        ...readPieces(checker, expression),
        literal.text,
      ]),
    ]
  if (
    ts.isBinaryExpression(value) &&
    value.operatorToken.kind === ts.SyntaxKind.PlusToken
  )
    return [
      ...readPieces(checker, value.left),
      ...readPieces(checker, value.right),
    ]
  if (isName(value) && !isId(value)) {
    const initializer = initializerOf(checker, value)
    const pieces = initializer && readPieces(checker, initializer)
    // A constant made of a call says nothing: its name does.
    if (pieces?.every((piece) => typeof piece === "string" || isName(piece)))
      return pieces
  }
  return [value]
}

const isName = (node: ts.Expression): boolean =>
  ts.isIdentifier(node) ||
  (ts.isPropertyAccessExpression(node) && isName(unwrap(node.expression)))

/** Only an id is sure to hold no character that MSW would read as a pattern. */
const isId = (node: ts.Expression) =>
  isName(node) && /id$/i.test(node.getText())

const rootOf = (node: ts.Expression): ts.Expression =>
  ts.isPropertyAccessExpression(node) ? rootOf(unwrap(node.expression)) : node

/** Whether a name means the same where the handler is written as where the address is. */
const isInScope = (
  checker: ts.TypeChecker,
  node: ts.Expression,
  at: ts.Node,
) => {
  const root = rootOf(node)
  // An exported constant has a symbol in its file and another outside.
  const same = (symbol: ts.Symbol | undefined) =>
    symbol && checker.getExportSymbolOfSymbol(symbol)
  const meant = same(symbolOf(checker, root))
  return checker
    .getSymbolsInScope(at, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
    .some(
      (symbol) =>
        symbol.name === root.getText() &&
        same(
          symbol.flags & ts.SymbolFlags.Alias
            ? checker.getAliasedSymbol(symbol)
            : symbol,
        ) === meant,
    )
}

/** What fills one parameter of the address: a name of the test's, or a code expression. */
type Segment = { text: string } | { name: string } | { code: string }

export interface Match {
  handler: Generated
  /** The parameters the test writes out, as code. */
  params: [name: string, code: string][]
  /** Whether the test calls a parameter by another name than the API. */
  renamed: boolean
}

const fits = (segments: Segment[], handler: Generated): Match | undefined => {
  const described = handler.path.slice(1).split("/")
  if (described.length !== segments.length) return undefined
  const params: Match["params"] = []
  let renamed = false
  for (const [index, segment] of segments.entries()) {
    const expected = described[index]!
    if (!expected.startsWith(":")) {
      if (!("text" in segment) || segment.text !== expected) return undefined
      continue
    }
    const name = expected.slice(1)
    if ("name" in segment) renamed ||= segment.name !== name
    else
      params.push([
        name,
        "code" in segment ? segment.code : JSON.stringify(segment.text),
      ])
  }
  return { handler, params, renamed }
}

/** Finds the generated handler of an address, or says why there is none. */
export const matchAddress = (
  checker: ts.TypeChecker,
  method: string,
  address: ts.Expression,
  { handlers, bases }: { handlers: Generated[]; bases: string[] },
): Match | string => {
  const expressions: ts.Expression[] = []
  const pattern = readPieces(checker, address)
    .map((piece) =>
      typeof piece === "string" ? piece : `\0${expressions.push(piece) - 1}\0`,
    )
    .join("")
  const shown = pattern.replace(
    /\0(\d+)\0/g,
    (_, index: string) => `\${${expressions[Number(index)]!.getText()}}`,
  )
  const base = bases
    .toSorted((a, b) => b.length - a.length)
    .find((known) =>
      pattern.startsWith(
        `${known.includes("://") || !pattern.startsWith("*") ? "" : "*"}${known}/`,
      ),
    )
  if (base === undefined)
    return `\`${shown}\` is not under ${bases.map((known) => `"${known}"`).join(" or ")}`
  const path = pattern.replace(/^\*/, "").slice(base.length)
  if (/[?*()+]/.test(path)) return `\`${shown}\` is not a plain address`

  const segments: Segment[] = []
  for (const text of path.slice(1).split("/")) {
    const whole = /^\0(\d+)\0$/.exec(text)
    if (!whole) {
      if (text.includes("\0")) return `\`${shown}\` cuts a segment in two`
      segments.push(text.startsWith(":") ? { name: text.slice(1) } : { text })
      continue
    }
    const expression = expressions[Number(whole[1])]!
    const code = expression.getText()
    if (!isId(expression))
      return `\`${shown}\` holds \`${code}\`, whose value is unknown`
    if (!isInScope(checker, expression, address)) {
      const written = initializerOf(checker, expression)
      if (written && ts.isStringLiteralLike(written)) {
        segments.push({ text: written.text })
        continue
      }
      return `\`${shown}\` holds \`${code}\`, which this file does not know`
    }
    segments.push({ code })
  }

  const matches = handlers
    .filter((handler) => handler.method === method)
    .flatMap((handler) => fits(segments, handler) ?? [])
    // `/notes/recent` is not the note called "recent".
    .toSorted((a, b) => a.params.length - b.params.length)
  return (
    matches[0] ??
    `The API has no ${method.toUpperCase()} \`${shown.replace(/^\*/, "")}\``
  )
}
