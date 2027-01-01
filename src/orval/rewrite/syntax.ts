import ts from "typescript"

import type { Range } from "./edits.js"

/** An expression without the types and parentheses around it. */
export const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isParenthesizedExpression(node) ||
  ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node

export const symbolOf = (checker: ts.TypeChecker, node: ts.Node) => {
  const symbol = ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node)
  return symbol && symbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol
}

const isFromMsw = (node: ts.Node | undefined) =>
  node?.getSourceFile().fileName.includes("/node_modules/msw/") ?? false

/** Whether a name, or a property of a namespace, is `http` or `HttpResponse`. */
export const isOfMsw = (checker: ts.TypeChecker, node: ts.Node) => {
  if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node))
    return false
  const symbol = symbolOf(checker, node)
  return (
    /^(http|HttpResponse)$/.test(symbol?.name ?? "") &&
    isFromMsw(symbol?.declarations?.[0])
  )
}

/** Every call that makes a handler with MSW itself, whatever this file calls it. */
export const findHandlers = (checker: ts.TypeChecker, source: ts.SourceFile) =>
  findNodes(
    source,
    (node): node is ts.CallExpression | ts.NewExpression =>
      ts.isCallExpression(node) || ts.isNewExpression(node),
  ).filter((call) => {
    const signature = checker.getResolvedSignature(call)
    return (
      isFromMsw(signature?.declaration) &&
      /^(Http|GraphQL|WebSocket)Handler$/.test(
        signature!.getReturnType().getSymbol()?.name ?? "",
      )
    )
  })

/** Every node inside another that passes a test. `into` says which ones to look into. */
export const findNodes = <Found extends ts.Node>(
  node: ts.Node,
  is: (node: ts.Node) => node is Found,
  into: (node: ts.Node) => boolean = () => true,
): Found[] => {
  const found: Found[] = []
  const visit = (child: ts.Node) => {
    if (is(child)) found.push(child)
    if (into(child)) ts.forEachChild(child, visit)
  }
  ts.forEachChild(node, visit)
  return found
}

/** What the file assigns to a variable or a parameter after it declares it. */
export const assignedTo = (
  checker: ts.TypeChecker,
  declaration: ts.Declaration,
) =>
  findNodes(declaration.getSourceFile(), ts.isBinaryExpression)
    .filter(
      ({ left, operatorToken }) =>
        operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(left) &&
        symbolOf(checker, left)?.valueDeclaration === declaration,
    )
    .map(({ right }) => right)

export const isInlineFunction = (
  node: ts.Node,
): node is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node)

/** What a function returns, as its own statements say. */
export const returnsOf = (fn: ts.FunctionLikeDeclaration) => {
  const { body } = fn
  if (!body) return []
  if (!ts.isBlock(body)) return [body]
  return findNodes(
    body,
    ts.isReturnStatement,
    (node) => !ts.isFunctionLike(node),
  ).flatMap(({ expression }) => expression ?? [])
}

export const rangeOf = (node: ts.Node): Range => [
  node.getStart(),
  node.getEnd(),
]
