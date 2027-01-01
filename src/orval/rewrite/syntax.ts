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
