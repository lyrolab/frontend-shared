import ts from "typescript"

import type { Generated } from "./client.js"
import { assignedTo, symbolOf, unwrap } from "./syntax.js"

/** An address in pieces: what is known of it, and the expressions that fill the rest. */
type Piece = string | ts.Expression

/** The address of a handler, where a hole such as `\0 0\0` stands for an expression. */
interface Address {
  node: ts.Expression
  pattern: string
  expressions: ts.Expression[]
}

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

/** Whether a name means the same in a handler as in the address it was given. */
const meansTheSame = (
  checker: ts.TypeChecker,
  node: ts.Expression,
  address: ts.Expression,
) => {
  if (ts.findAncestor(node, (parent) => parent === address)) return true
  const root = rootOf(node)
  const declaration = symbolOf(checker, root)?.valueDeclaration
  const isFixed =
    declaration && ts.isParameter(declaration)
      ? assignedTo(checker, declaration).length === 0
      : initializerOf(checker, root) !== undefined
  return (
    isFixed &&
    checker
      .getSymbolsInScope(address, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
      .includes(checker.getSymbolAtLocation(root)!)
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

export const readAddress = (
  checker: ts.TypeChecker,
  node: ts.Expression,
): Address => {
  const expressions: ts.Expression[] = []
  const pattern = readPieces(checker, node)
    .map((piece) =>
      typeof piece === "string" ? piece : `\0${expressions.push(piece) - 1}\0`,
    )
    .join("")
  return { node, pattern, expressions }
}

const HOLE = /\0(\d+)\0/g

const show = (pattern: string, { expressions }: Address) =>
  pattern.replace(
    HOLE,
    (_, index: string) => `\${${expressions[Number(index)]!.getText()}}`,
  )

/** Whether a generated handler, which answers any host and prefix, could take the calls of another. */
export const wouldCatch = (
  { path }: Generated,
  own: Address,
  other: Address,
) => {
  const described = path.slice(1).split("/").toReversed()
  const prefixOf = (address: Address) =>
    show(
      address.pattern.split("/").slice(0, -described.length).join("/"),
      address,
    )
  const [prefix, otherPrefix] = [prefixOf(own), prefixOf(other)]
  if (prefix === "*" || prefix === otherPrefix) return false
  // Within one API, no id is a word of its addresses.
  const isSameApi = otherPrefix.startsWith(`${prefix}/`)
  const segments = other.pattern.split("/").toReversed()
  for (const [index, expected] of described.entries()) {
    const segment = segments[index]
    if (segment === undefined) return false
    const holes = [...segment.matchAll(HOLE)].map(
      ([, hole]) => other.expressions[Number(hole)]!,
    )
    // What is not one plain segment can stand for the whole rest.
    if (/[?*()+]/.test(segment) || !holes.every(isId)) return true
    const isKnown = holes.length === 0 && !segment.startsWith(":")
    if (
      !expected.startsWith(":") &&
      segment !== expected &&
      (isKnown || isSameApi)
    )
      return false
  }
  return true
}

/** Finds the generated handler of an address, or says why there is none. */
export const matchAddress = (
  checker: ts.TypeChecker,
  method: string,
  address: Address,
  { handlers, bases }: { handlers: Generated[]; bases: string[] },
): Match | string => {
  const { node, pattern, expressions } = address
  const shown = show(pattern, address)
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
    const written = initializerOf(checker, expression)
    if (meansTheSame(checker, expression, node)) segments.push({ code })
    else if (written && ts.isStringLiteralLike(written))
      segments.push({ text: written.text })
    else return `\`${shown}\` holds \`${code}\`, which comes from elsewhere`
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
