import { dirname, resolve } from "node:path"

import { withExceptions } from "./exceptions.js"
import {
  importedName,
  importOf,
  isFunction,
  memberName,
  returnsOf,
  specifierName,
  textOf,
  unwrap,
  valuesOf,
  variableOf,
  visitModules,
} from "./syntax.js"

const HANDLER = /^get[A-Z]\w*MockHandler$/
const ALL_HANDLERS = /^get[A-Z]\w*Mock$/
const HANDLER_FILE = /\.msw(\.[jt]s)?$/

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

/**
 * Whether an import, from this file, reaches one of these modules. Each is a package, or a path
 * from the front end's folder; an alias hides where a path starts, so its end is what counts.
 */
const reaches = (modules, filename) => {
  const ends = modules.map(
    (module) =>
      `/${module.replace(/^(\.?\/)?(src\/)?|\/+$|\.[mc]?[jt]sx?$/g, "")}/`,
  )
  return (source) => {
    const path = source.startsWith(".")
      ? resolve(dirname(filename), source).replaceAll("\\", "/")
      : source
    const whole = `/${path.replace(/\.[mc]?[jt]sx?$/, "")}/`
    return ends.some((end) => whole.includes(end))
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

/** Whether a value is written here, rather than taken from a fixture. */
const isWritten = (context, expression, seen = new Set()) => {
  const node = unwrap(expression)
  if (!node || seen.has(node)) return false
  seen.add(node)
  const check = (value) => isWritten(context, value, seen)
  const checkCallbacks = (values) =>
    values.filter((value) => isFunction(unwrap(value))).some(check)

  if (isFunction(node)) return returnsOf(context, node).some(check)
  switch (node.type) {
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
    case "SequenceExpression":
      return check(node.expressions.at(-1))
    case "Identifier":
      return valuesOf(context, node).some(check)
    case "MemberExpression": {
      const object = unwrap(node.object)
      const name = memberName(node)
      const owners =
        object.type === "Identifier" ? valuesOf(context, object) : [object]
      return owners
        .map(unwrap)
        .flatMap((owner) =>
          owner.type === "ObjectExpression" ? owner.properties : [],
        )
        .some(
          (property) =>
            property.type === "Property" &&
            (property.key.name ?? property.key.value) === name &&
            check(property.value),
        )
    }
    case "CallExpression": {
      const callee = unwrap(node.callee)
      // Of a whole response, as `respondWith` takes them, only a refusal may say its own.
      if (callee.object?.name === "Response" && memberName(callee) === "json")
        return check(node.arguments[0]) && !isRefusal(node.arguments[1])
      if (callee.type === "Identifier")
        return callee.name === "structuredClone" && !variableOf(context, callee)
          ? node.arguments.some(check)
          : valuesOf(context, callee).some(check)
      if (callee.type !== "MemberExpression") return check(callee)
      // `Object.assign({ … })`, `[{ … }].slice(1)`, `names.map((name) => ({ name }))`
      return (
        (callee.object.name === "Object" && node.arguments.some(check)) ||
        (unwrap(callee.object).type === "ArrayExpression" &&
          check(callee.object)) ||
        checkCallbacks(node.arguments)
      )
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

    const checkCall = (node) => {
      const name = importedName(context, node.callee)
      const [answer, body] = node.arguments
      if (!name) return
      if (ALL_HANDLERS.test(name)) {
        const callee = unwrap(node.callee)
        const source =
          callee.type === "Identifier" && importOf(context, callee)?.source
        if (source ? HANDLER_FILE.test(source) : callee.type !== "Identifier")
          context.report({
            node,
            message: `\`${name}()\` answers every call with nothing. Give each handler the screen needs an answer from the fixtures folder.`,
          })
      } else if (HANDLER.test(name)) {
        const given = unwrap(answer)
        if (!given || given.name === "undefined" || given.operator === "void")
          context.report({
            node,
            message: `\`${name}\` answers nothing. Give it an answer from the fixtures folder, or \`nothing\` when the call has no body.`,
          })
        else if (isWritten(context, given))
          context.report({
            node: answer,
            message: WRITTEN,
          })
      } else if (name === "respondWith") {
        if (isWritten(context, answer))
          context.report({ node: answer, message: WRITTEN })
      } else if (name === "respond" && body) {
        const status = unwrap(answer)
        if (!(status.value >= 400) && isWritten(context, body))
          context.report({
            node: body,
            message:
              "Do not write an answer here. Only a refusal (400 and more) may say its own: take this one from the fixtures folder.",
          })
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
    const isClient = reaches(context.options[0].modules, context.filename)
    const report = (node, source) =>
      context.report({
        node,
        message: `Do not replace "${source}": the test would no longer prove that the app calls its API. ${USE_ORVAL}`,
      })
    return {
      CallExpression(node) {
        const callee = unwrap(node.callee)
        const method = importedName(context, callee)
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
    const isOld = reaches(context.options[0].modules, context.filename)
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
