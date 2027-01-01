import { readdirSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"

import { findNodes } from "./syntax.js"

/** A handler Orval generated, as its own file says. */
export interface Generated {
  name: string
  file: string
  method: string
  /** The address in the API's description, in MSW's words: `/v1/notes/:noteId`. */
  path: string
  status: number
  answer: "json" | "none" | "other"
  /** The type of the answer, in the file of the handler. */
  type: ts.TypeNode | undefined
}

export const handlerFiles = (client: string) =>
  readdirSync(client, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".msw.ts"))
    .map((name) => join(client, name))

const readHandler = (
  name: string,
  fn: ts.ArrowFunction,
): Generated | undefined => {
  const call = findNodes(fn, ts.isCallExpression).find(
    ({ expression }) =>
      ts.isPropertyAccessExpression(expression) &&
      expression.expression.getText() === "http",
  )
  const [path] = call?.arguments ?? []
  if (!call || !path || !ts.isStringLiteral(path)) return undefined
  const response = findNodes(fn, ts.isReturnStatement).at(-1)?.expression
  const status = /status: (\d+)/.exec(response?.getText() ?? "")
  const type = fn.parameters[0]?.type
  const answer = type && ts.isUnionTypeNode(type) ? type.types[0] : undefined
  return {
    name,
    file: fn.getSourceFile().fileName,
    method: (call.expression as ts.PropertyAccessExpression).name.text,
    path: path.text.replace(/^\*/, ""),
    status: Number(status?.[1] ?? 200),
    answer: response?.getText().startsWith("HttpResponse.json")
      ? "json"
      : answer?.kind === ts.SyntaxKind.VoidKeyword
        ? "none"
        : "other",
    type: answer,
  }
}

/** Every handler of a generated client. */
export const readClient = (program: ts.Program, files: string[]): Generated[] =>
  files.flatMap((file) =>
    (program.getSourceFile(file)?.statements ?? []).flatMap((statement) => {
      if (!ts.isVariableStatement(statement)) return []
      const [declaration] = statement.declarationList.declarations
      const { name, initializer } = declaration!
      return name.getText().endsWith("MockHandler") &&
        initializer &&
        ts.isArrowFunction(initializer)
        ? (readHandler(name.getText(), initializer) ?? [])
        : []
    }),
  )
