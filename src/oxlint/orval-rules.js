import { dirname, resolve } from "node:path"

import { withExceptions } from "./exceptions.js"
import {
  importOf,
  isFunction,
  memberName,
  originOf,
  returnsOf,
  specifierName,
  textOf,
  unwrap,
  visitModules,
} from "./syntax.js"

const HANDLER = /^get[A-Z]\w*MockHandler$/
const ALL_HANDLERS = /^get[A-Z]\w*Mock$/
const HANDLER_FILE = /\.msw(\.[jt]s)?$/
const TESTING = "@lyrolab/frontend-shared/orval/testing"

const WRITTEN =
  "Do not write an answer here. Call the fixture, and pass it what this test needs: `note({ title: … })`."

const isMsw = (source) => /^msw(\/core(\/.*)?)?$/.test(source)
const MSW_NAMES = ["http", "HttpResponse", "HttpHandler"]

const strings = { type: "array", items: { type: "string" } }
const options = (properties) => [
  { type: "object", properties, additionalProperties: false },
]

const USE_ORVAL =
  "Use the handler Orval generates for this call, `get…MockHandler(…)`, with an answer from the fixtures folder."

const withoutExtension = (path) => path.replace(/\/+$|\.[mc]?[jt]sx?$/, "")

/**
 * Whether an import, from this file, reaches one of these modules. Each is a package, or a path
 * from the front end's folder; an alias hides where a path starts, so its end is what counts.
 */
const reaches = (modules, { cwd, filename }) => {
  const absolute = (from, path) => resolve(from, path).replaceAll("\\", "/")
  const ends = modules.map((module) => {
    const path = withoutExtension(module).replace(/^\.\//, "")
    return path.startsWith("../")
      ? `${absolute(cwd, path)}/`
      : `/${path.replace(/^src\//, "")}/`
  })
  return (source) => {
    const path = source.startsWith(".")
      ? absolute(dirname(filename), source)
      : `/${source}`
    return ends.some((end) => `${withoutExtension(path)}/`.includes(end))
  }
}

const noHandwrittenHandlers = {
  meta: {
    type: "problem",
    docs: { description: "Mock calls with Orval's handlers only." },
    // In fixtures, which may write a handler Orval has none for, only handing MSW over is refused.
    schema: options({ exportsOnly: { type: "boolean" } }),
  },
  create(context) {
    const [{ exportsOnly = false } = {}] = context.options
    const messageFor = (name) =>
      exportsOnly
        ? `Do not hand over ${name} of MSW: export a handler instead, so that tests only give answers.`
        : `Do not write a handler with ${name} of MSW. ${USE_ORVAL} For a refusal, \`respond(404, …)\`. A call of another company's API goes to the fixtures folder.`

    const modules = visitModules((node, source, names) => {
      if (!isMsw(source)) return
      if (exportsOnly && !node.type.startsWith("Export")) return
      if (names === null || names.includes("*"))
        context.report({
          node,
          message: `Name what you take from MSW. ${messageFor("the whole")}`,
        })
      for (const name of names ?? [])
        if (MSW_NAMES.includes(name))
          context.report({ node, message: messageFor(name) })
    })
    if (!exportsOnly) return modules

    const checkExported = (node) => {
      const value = unwrap(node)
      if (value?.type !== "Identifier") return
      const found = importOf(context, value)
      if (
        found &&
        isMsw(found.source) &&
        [...MSW_NAMES, "*"].includes(found.name)
      )
        context.report({ node, message: messageFor(found.name) })
    }
    return {
      ...modules,
      ExportNamedDeclaration(node) {
        if (node.source) return modules.ExportNamedDeclaration(node)
        for (const { local } of node.specifiers) checkExported(local)
        for (const { init } of node.declaration?.declarations ?? [])
          checkExported(init)
      },
      ExportDefaultDeclaration: (node) => checkExported(node.declaration),
    }
  },
}

const isRefusal = (init) =>
  unwrap(init)?.properties?.some(
    ({ key, value }) =>
      key && specifierName(key) === "status" && unwrap(value).value >= 400,
  )

/** Whether an expression writes an answer on the spot. What a name stands for is not looked up. */
const isWritten = (context, expression) => {
  const node = unwrap(expression)
  const check = (value) => isWritten(context, value)
  if (isFunction(node)) return returnsOf(context, node).some(check)
  switch (node?.type) {
    case "ObjectExpression":
      return true
    case "ArrayExpression":
      return node.elements.some(check)
    case "SpreadElement":
      return check(node.argument)
    case "ConditionalExpression":
      return check(node.consequent) || check(node.alternate)
    case "LogicalExpression":
      return check(node.left) || check(node.right)
    case "NewExpression":
      return (
        node.callee.name === "Response" &&
        check(node.arguments[0]) &&
        !isRefusal(node.arguments[1])
      )
    case "CallExpression": {
      const callee = unwrap(node.callee)
      const [first, second] = node.arguments
      if (callee.name === "structuredClone") return check(first)
      if (callee.type !== "MemberExpression") return false
      switch (`${callee.object.name}.${memberName(callee)}`) {
        // Of a whole response, only a refusal may say its own.
        case "Response.json":
          return check(first) && !isRefusal(second)
        case "JSON.stringify":
        case "Promise.resolve":
        case "Object.assign":
          return node.arguments.some(check)
        default:
          // `names.map((name) => ({ name }))`
          return isFunction(unwrap(first)) && check(first)
      }
    }
    default:
      return false
  }
}

const answersFromFixtures = {
  meta: {
    type: "problem",
    docs: { description: "Take the answers of handlers from fixtures." },
    schema: options({ exportsOnly: { type: "boolean" } }),
  },
  create(context) {
    const [{ exportsOnly = false } = {}] = context.options
    const modules = visitModules((node, source, names) => {
      if (!node.type.startsWith("Export")) return
      const named = (names ?? []).some((name) => HANDLER.test(name))
      if (named || (names === null && HANDLER_FILE.test(source)))
        context.report({
          node,
          message:
            "Do not hand over a handler Orval generates: import it from its generated file, where its name says what it answers.",
        })
    })
    if (exportsOnly) return modules

    const isNothing = (answer) =>
      !answer || answer.name === "undefined" || answer.operator === "void"

    const checkCall = (node) => {
      const { source, name } = originOf(context, node.callee) ?? {}
      const [answer, body] = node.arguments.map(unwrap)
      const refuse = (message, at = node) =>
        context.report({ node: at, message })
      if (HANDLER_FILE.test(source) && ALL_HANDLERS.test(name))
        refuse(
          `\`${name}()\` answers every call with nothing. Give each handler the screen needs an answer from the fixtures folder.`,
        )
      else if (HANDLER.test(name)) {
        if (isNothing(answer))
          refuse(
            `\`${name}\` answers nothing. Give it an answer from the fixtures folder, or \`nothing\` when the call has no body.`,
          )
        else if (isWritten(context, answer)) refuse(WRITTEN, answer)
      } else if (source !== TESTING) return
      else if (name === "respondWith" && isWritten(context, answer))
        refuse(WRITTEN, answer)
      else if (name === "respond") {
        const written = body ?? answer
        if (!(body && answer.value >= 400) && isWritten(context, written))
          refuse(
            "Do not write an answer here. Only a refusal (400 and more) may say its own: take this one from the fixtures folder.",
            written,
          )
      }
    }
    return {
      ...modules,
      CallExpression(node) {
        modules.CallExpression(node)
        checkCall(node)
      },
    }
  },
}

const noMockedClient = {
  meta: {
    type: "problem",
    docs: {
      description: "Test through the real client, and mock the network.",
    },
    schema: options({ modules: strings }),
  },
  create(context) {
    const isClient = reaches(context.options[0].modules, context)
    const report = (node, source) =>
      context.report({
        node,
        message: `Do not replace "${source}": the test would no longer prove that the app calls its API. ${USE_ORVAL}`,
      })
    return {
      CallExpression(node) {
        const callee = unwrap(node.callee)
        const method = callee.type === "MemberExpression" && memberName(callee)
        const target = unwrap(node.arguments[0])
        if (!target) return
        if (["mock", "doMock"].includes(method)) {
          const source =
            textOf(target) ??
            (target.type === "ImportExpression" && textOf(target.source))
          if (source && isClient(source)) report(node, source)
        } else if (method === "spyOn" && target.type === "Identifier") {
          const source = importOf(context, target)?.source
          if (source && isClient(source)) report(node, source)
        }
      },
    }
  },
}

const noOldClient = {
  meta: {
    type: "problem",
    docs: { description: "Leave the project's old client." },
    schema: options({ modules: strings }),
  },
  create(context) {
    const isOld = reaches(context.options[0].modules, context)
    const check = (node, source) => {
      if (isOld(source))
        context.report({
          node,
          message: `Do not import the old client, "${source}". Import the hook, the function or the type from the client Orval generates.`,
        })
    }
    return {
      ...visitModules(check),
      TSImportType: (node) => {
        const source = textOf(node.source ?? node.argument?.literal)
        if (source) check(node, source)
      },
    }
  },
}

export const orvalRules = Object.fromEntries(
  Object.entries({
    "no-handwritten-handlers": noHandwrittenHandlers,
    "answers-from-fixtures": answersFromFixtures,
    "no-mocked-client": noMockedClient,
    "no-old-client": noOldClient,
  }).map(([name, rule]) => [name, withExceptions(name, rule)]),
)
