/** What the lint rules ask of a syntax tree. */

const WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "ParenthesizedExpression",
  "ChainExpression",
  "AwaitExpression",
])

const FUNCTIONS = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "FunctionDeclaration",
])

export const isFunction = (node) => FUNCTIONS.has(node?.type)

export const unwrap = (node) => {
  let inner = node
  while (WRAPPERS.has(inner?.type)) inner = inner.expression ?? inner.argument
  return inner
}

/** A plain string, written between quotes or backticks. */
export const textOf = (node) => {
  const value = unwrap(node)
  if (value?.type === "Literal" && typeof value.value === "string")
    return value.value
  if (value?.type === "TemplateLiteral" && value.expressions.length === 0)
    return value.quasis[0].value.cooked
  return undefined
}

/** `"name"` or `name`, as imports and exports write it. */
export const specifierName = (node) => node.name ?? node.value

export const memberName = (node) =>
  node.computed ? textOf(node.property) : node.property.name

const variableOf = (context, node) => {
  for (
    let scope = context.sourceCode.getScope(node);
    scope;
    scope = scope.upper
  ) {
    const found = scope.set.get(node.name)
    if (found) return found
  }
  return undefined
}

/** The import behind a name: `{ source, name }`, where `*` is the whole module. */
export const importOf = (context, node) => {
  const definition = variableOf(context, node)?.defs[0]
  if (definition?.type !== "ImportBinding") return undefined
  const { node: specifier, parent } = definition
  return {
    source: parent.source.value,
    name:
      specifier.type === "ImportSpecifier"
        ? specifierName(specifier.imported)
        : specifier.type === "ImportNamespaceSpecifier"
          ? "*"
          : "default",
  }
}

/** Where a file takes a value: `{ source, name }`, for `name` or `module.name`. */
export const originOf = (context, expression) => {
  const node = unwrap(expression)
  if (node?.type === "Identifier") return importOf(context, node)
  const object = node?.type === "MemberExpression" && unwrap(node.object)
  const found = object?.type === "Identifier" && importOf(context, object)
  return found?.name === "*"
    ? { source: found.source, name: memberName(node) }
    : undefined
}

/** What a function returns, leaving aside the functions inside it. */
export const returnsOf = (context, fn) => {
  if (fn.body.type !== "BlockStatement") return [fn.body]
  const found = []
  const visit = (node) => {
    if (!node || isFunction(node)) return
    if (node.type === "ReturnStatement" && node.argument)
      found.push(node.argument)
    for (const key of context.sourceCode.visitorKeys[node.type] ?? [])
      for (const child of [node[key]].flat()) visit(child)
  }
  visit(fn.body)
  return found
}

/** Calls `check` with each module this file loads, and the names it takes: `null` when unknown. */
export const visitModules = (check) => {
  const fromDeclaration = (names) => (node) =>
    node.source && check(node, node.source.value, names(node))
  const fromCall = (node) => {
    const callee = unwrap(node.callee)
    const loads =
      callee.name === "require" ||
      (callee.type === "MemberExpression" &&
        ["importActual", "importOriginal", "requireActual"].includes(
          memberName(callee),
        ))
    const source = loads && textOf(node.arguments[0])
    if (source) check(node, source, null)
  }
  return {
    ImportDeclaration: fromDeclaration((node) =>
      node.specifiers.flatMap((specifier) =>
        specifier.type === "ImportSpecifier"
          ? specifier.importKind === "type" || node.importKind === "type"
            ? []
            : [specifierName(specifier.imported)]
          : specifier.type === "ImportNamespaceSpecifier" &&
              node.importKind !== "type"
            ? ["*"]
            : [],
      ),
    ),
    ExportNamedDeclaration: fromDeclaration((node) =>
      node.exportKind === "type"
        ? []
        : node.specifiers
            .filter(({ exportKind }) => exportKind !== "type")
            .map(({ local }) => specifierName(local)),
    ),
    ExportAllDeclaration: fromDeclaration((node) =>
      node.exportKind === "type" ? [] : null,
    ),
    ImportExpression: (node) => {
      const source = textOf(node.source)
      if (source) check(node, source, null)
    },
    CallExpression: fromCall,
  }
}
