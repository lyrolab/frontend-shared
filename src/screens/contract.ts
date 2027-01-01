import { Ajv, type ValidateFunction } from "ajv"
import { readFileSync } from "node:fs"

type Json = Record<string, unknown>
type Answer = { content?: Record<string, { schema?: Json }> }
type Operation = { responses: Record<string, Answer | { $ref: string }> }

interface Document {
  paths: Record<string, Record<string, Partial<Operation>>>
  components?: Json
}

/** What a mock answered, as the browser gets it. */
export interface MockedAnswer {
  method: string
  path: string
  status: number
  /** The `Content-Type` header. */
  type: string | null
  body: Buffer
}

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const BOUNDS = [
  ["minimum", "exclusiveMinimum"],
  ["maximum", "exclusiveMaximum"],
] as const

/**
 * OpenAPI 3.0 says `nullable`, which JSON Schema has no word for. Its `oneOf` lists what a value
 * may be: options that overlap are common, so a value may match several. Its exclusive bounds are flags beside the bound they change.
 */
const toJsonSchema = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(toJsonSchema)
  if (!isRecord(value)) return value
  const { nullable, discriminator: _, example: __, ...rest } = value
  for (const [bound, exclusive] of BOUNDS) {
    if (rest[exclusive] === true) {
      rest[exclusive] = rest[bound]
      delete rest[bound]
    } else if (rest[exclusive] === false) delete rest[exclusive]
  }
  const schema = Object.fromEntries(
    Object.entries(rest).map(([key, child]) => [
      key === "oneOf" && Array.isArray(child) ? "anyOf" : key,
      toJsonSchema(child),
    ]),
  )
  return nullable === true ? { anyOf: [schema, { type: "null" }] } : schema
}

const escape = (text: string) => text.replace(/[.*+?^$()|[\]\\]/g, "\\$&")

const pattern = (path: string) =>
  new RegExp(`^${escape(path).replace(/\{[^}]+\}/g, "[^/]+")}$`)

const mediaType = (type: string) => type.split(";", 1)[0]!.trim().toLowerCase()

const isJson = (type: string) => /^application\/(.+\+)?json$/.test(type)

/** How many types a described one stands for, as `image/*` or `application/*+json` does. */
const wildcards = (described: string) => described.split("*").length

/** The described type that says most about this one: itself, or else the narrowest range. */
const describedType = (type: string, described: string[]) =>
  described
    .filter((known) =>
      new RegExp(
        `^${escape(mediaType(known)).replaceAll("\\*", "[^/]+")}$`,
      ).test(type),
    )
    .toSorted((a, b) => wildcards(a) - wildcards(b) || b.length - a.length)[0]

/** The calls one OpenAPI document describes, each with the check of its answers. */
const readOperations = (file: string) => {
  const document = JSON.parse(readFileSync(file, "utf8")) as Document
  const ajv = new Ajv({
    strict: false,
    allErrors: true,
    // Fixtures name their items "h1" and "t1"; the screens never show an id.
    validateFormats: false,
  })
  ajv.addSchema({
    $id: "api",
    components: toJsonSchema(document.components ?? {}) as Json,
  })
  const validators = new Map<string, ValidateFunction>()

  const validator = (key: string, schema: Json) => {
    const known = validators.get(key)
    if (known) return known
    const absolute = JSON.parse(
      JSON.stringify(toJsonSchema(schema)).replaceAll(
        '"#/components/',
        '"api#/components/',
      ),
    ) as Json
    const made = ajv.compile(absolute)
    validators.set(key, made)
    return made
  }

  const describedAnswer = (
    { responses }: Operation,
    status: number,
  ): Answer | undefined => {
    const answer =
      responses[status] ??
      responses[`${String(status)[0]}XX`] ??
      responses.default
    return answer && "$ref" in answer
      ? (answer.$ref
          .replace("#/", "")
          .split("/")
          .reduce<unknown>(
            (found, key) => (found as Json)[key],
            document,
          ) as Answer)
      : answer
  }

  const checkJson = (key: string, schema: Json, body: Buffer) => {
    let value: unknown
    try {
      value = JSON.parse(body.toString("utf8"))
    } catch (error) {
      return [`: ${String(error)}`]
    }
    const validate = validator(key, schema)
    if (validate(value)) return []
    const errors = validate.errors ?? []
    // A nullable value of the wrong shape also fails "null" and "either"; the shape says what is wrong.
    const precise = errors.filter(
      ({ keyword, params }) =>
        keyword !== "anyOf" && !(keyword === "type" && params.type === "null"),
    )
    return (precise.length ? precise : errors)
      .slice(0, 3)
      .map(
        ({ instancePath, message }) =>
          `${instancePath && ` at ${instancePath}`}: ${message}`,
      )
  }

  const check = (
    name: string,
    operation: Operation,
    { status, type, body }: MockedAnswer,
  ) => {
    const answer = describedAnswer(operation, status)
    // Any call can meet a server error, so the API does not have to describe one.
    if (!answer)
      return status >= 500 ? [] : [`${name} never answers ${status} in the API`]
    const described = Object.keys(answer.content ?? {})
    if (described.length === 0)
      return body.length === 0
        ? []
        : [`${name} answers ${status} without a body in the API`]
    const expected = `where the API describes ${described.join(", ")}`
    if (body.length === 0) return [`${name} answers nothing, ${expected}`]
    const given = mediaType(type ?? "")
    const match = describedType(given, described)
    if (!match)
      return [
        `${name} answers ${given || "a body without a type"}, ${expected}`,
      ]
    const schema = answer.content?.[match]?.schema
    if (!schema || !isJson(given)) return []
    return checkJson(`${name} ${status} ${match}`, schema, body).map(
      (detail) => `${name}${detail}`,
    )
  }

  return Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.entries(methods).flatMap(([method, operation]) => {
      // A path also has words for all of its methods, such as `parameters`.
      if (!operation.responses) return []
      const name = `${method.toUpperCase()} ${path}`
      return {
        file,
        name,
        method: method.toUpperCase(),
        path,
        match: pattern(path),
        check: (answer: MockedAnswer) =>
          check(name, operation as Operation, answer),
      }
    }),
  )
}

/** Checks a mocked answer against the OpenAPI documents of the back ends. */
export const createContract = (files: string | string[]): Contract => {
  const operations = [files]
    .flat()
    .flatMap(readOperations)
    // `/orders/new` wins over `/orders/{id}`.
    .toSorted((a, b) => a.path.split("{").length - b.path.split("{").length)
  const places = new Map<string, string>()
  for (const { file, name } of operations) {
    const place = name.replace(/\{[^}]+\}/g, "{}")
    const other = places.get(place)
    if (other && other !== file)
      throw new Error(
        `${other} and ${file} both describe ${name}: keep it in one file of \`api.contract\``,
      )
    places.set(place, file)
  }
  const find = (method: string, path: string) =>
    operations.find(
      (known) => known.method === method && known.match.test(path),
    )
  const check = (answer: MockedAnswer) =>
    find(answer.method, answer.path)?.check(answer) ?? [
      `${answer.method} ${answer.path} is not in the API`,
    ]
  return Object.assign(check, {
    describes: (method: string, path: string) =>
      find(method, path) !== undefined,
  })
}

export type Contract = ((answer: MockedAnswer) => string[]) & {
  describes: (method: string, path: string) => boolean
}
