import { Ajv, type ValidateFunction } from "ajv"
import { readFileSync } from "node:fs"

type Json = Record<string, unknown>
type Operation = {
  responses: Record<string, { content?: Record<string, { schema: Json }> }>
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

const pattern = (path: string) =>
  new RegExp(
    `^${path.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{[^}]+\}/g, "[^/]+")}$`,
  )

/** Checks a mocked answer against the backend's OpenAPI document. */
export const createContract = (file: string): Contract => {
  const document = JSON.parse(readFileSync(file, "utf8")) as {
    paths: Record<string, Record<string, Operation>>
    components: Json
  }
  const ajv = new Ajv({
    strict: false,
    allErrors: true,
    // Fixtures name their items "h1" and "t1"; the screens never show an id.
    validateFormats: false,
  })
  ajv.addSchema({
    $id: "api",
    components: toJsonSchema(document.components) as Json,
  })
  const paths = Object.entries(document.paths)
    .map(([path, operations]) => ({ path, operations, match: pattern(path) }))
    // `/orders/new` wins over `/orders/{id}`.
    .toSorted((a, b) => a.path.split("{").length - b.path.split("{").length)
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

  return (method: string, path: string, status: number, body: unknown) => {
    const found = paths.find(({ match }) => match.test(path))
    const operation = found?.operations[method.toLowerCase()]
    if (!found || !operation) return [`${method} ${path} is not in the API`]
    const schema =
      operation.responses[status]?.content?.["application/json"]?.schema
    if (!schema) return []
    const validate = validator(`${method} ${found.path} ${status}`, schema)
    if (validate(body)) return []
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
          `${method} ${found.path}${instancePath && ` at ${instancePath}`}: ${message}`,
      )
  }
}

export type Contract = (
  method: string,
  path: string,
  status: number,
  body: unknown,
) => string[]
