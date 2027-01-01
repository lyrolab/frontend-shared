import ts from "typescript"

import type { Generated } from "./client.js"
import { symbolOf, unwrap } from "./syntax.js"

/** What a template or a sum is made of. */
const partsOf = (node: ts.Expression): (string | ts.Expression)[] | undefined =>
  ts.isTemplateExpression(node)
    ? [
        node.head.text,
        ...node.templateSpans.flatMap(({ expression, literal }) => [
          expression,
          literal.text,
        ]),
      ]
    : ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.PlusToken
      ? [node.left, node.right]
      : undefined

/** The text of an expression made of constants only. Any other may have changed since. */
const constantOf = (
  checker: ts.TypeChecker,
  node: ts.Expression,
): string | undefined => {
  const value = unwrap(node)
  if (ts.isStringLiteralLike(value)) return value.text
  const texts = partsOf(value)?.map((part) =>
    typeof part === "string" ? part : constantOf(checker, part),
  )
  if (texts) return texts.includes(undefined) ? undefined : texts.join("")
  const declaration = symbolOf(checker, value)?.valueDeclaration
  return declaration &&
    ts.isVariableDeclaration(declaration) &&
    ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const &&
    declaration.initializer
    ? constantOf(checker, declaration.initializer)
    : undefined
}

const isName = (node: ts.Expression): boolean =>
  ts.isIdentifier(node) ||
  (ts.isPropertyAccessExpression(node) && isName(unwrap(node.expression)))

/** Only an id is sure to hold no character that MSW would read as a pattern. */
const isId = (node: ts.Expression) =>
  isName(node) && /id$/i.test(node.getText())

/** An address in pieces: what is known of it, and the expressions it holds in place. */
const readPieces = (
  checker: ts.TypeChecker,
  node: ts.Expression,
): (string | ts.Expression)[] => {
  const value = unwrap(node)
  return (
    partsOf(value)?.flatMap((part) =>
      typeof part === "string" ? part : readPieces(checker, part),
    ) ?? [isId(value) ? value : (constantOf(checker, value) ?? value)]
  )
}

/** What fills one segment of the address: a text, or a code expression. */
type Segment = { text: string } | { code: string }

export interface Match {
  handler: Generated
  /** The parameters the test writes out, as code. */
  params: [name: string, code: string][]
  /** Whether the test calls a parameter by another name than the API. */
  renamed: boolean
}

const fits = (segments: Segment[], handler: Generated): Match | undefined => {
  const described = handler.path.split("/")
  if (described.length !== segments.length) return undefined
  const params: Match["params"] = []
  let renamed = false
  for (const [index, segment] of segments.entries()) {
    const expected = described[index]!
    const text = "text" in segment ? segment.text : undefined
    if (!expected.startsWith(":")) {
      if (text !== expected) return undefined
    } else if (text?.startsWith(":")) renamed ||= text !== expected
    else
      params.push([
        expected.slice(1),
        "code" in segment ? segment.code : JSON.stringify(text),
      ])
  }
  return { handler, params, renamed }
}

/** Finds the generated handler that answers the same calls, or says why there is none. */
export const matchAddress = (
  checker: ts.TypeChecker,
  method: string,
  address: ts.Expression,
  handlers: Generated[],
): Match | string => {
  const holes: string[] = []
  let unknown: string | undefined
  const pattern = readPieces(checker, address)
    .map((piece) => {
      if (typeof piece === "string") return piece
      const code = piece.getText()
      if (!isId(piece)) unknown ??= code
      return `\0${holes.push(code) - 1}\0`
    })
    .join("")
  const shown = pattern.replace(
    /\0(\d+)\0/g,
    (_, index: string) => `\${${holes[Number(index)]}}`,
  )
  if (unknown)
    return `\`${shown}\` holds \`${unknown}\`, which may change or is unknown`
  if (/[?*()+]/.test(pattern.slice(1)))
    return `\`${shown}\` is not a plain address`
  const segments = pattern.split("/").map((text): Segment => {
    const hole = /^\0(\d+)\0$/.exec(text)
    return hole ? { code: holes[Number(hole[1])]! } : { text }
  })
  if (segments.some((segment) => "text" in segment && /\0/.test(segment.text)))
    return `\`${shown}\` cuts a segment in two`

  const matches = handlers
    .filter((handler) => handler.method === method)
    .flatMap((handler) => fits(segments, handler) ?? [])
    // `/notes/recent` is not the note called "recent".
    .toSorted((a, b) => a.params.length - b.params.length)
  return (
    matches[0] ??
    `no generated handler answers just ${method.toUpperCase()} \`${shown}\``
  )
}
