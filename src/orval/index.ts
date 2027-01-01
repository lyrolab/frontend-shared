import type { Config, OutputOptions } from "orval"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative, resolve } from "node:path"

import { findDescription } from "./description.js"
import { addressStart } from "./prefix.js"

type ClientBuilder = Extract<
  OutputOptions["client"],
  (...args: never) => unknown
>

export interface LyrolabOrvalOptions {
  /** The API's description. Default: `openapi.json` in the back-end package. */
  input?: string
  /** The folder of the generated client. Default: `src/api/generated`. */
  output?: string
  /**
   * What comes before the paths of the description in the addresses the MSW handlers answer, with
   * the origin or without. `checkAnswers` needs the same. Default: `/api`.
   */
  prefix?: string
  /** Orval's own options, over the preset's. */
  override?: OutputOptions["override"]
}

// Orval reads this file to learn the options of a call, so it spells them out.
const requestSource = (
  instance: string,
) => `/** Written by the Orval preset. Do not edit it. */
import type { AxiosError, AxiosRequestConfig } from "axios"

import {
  createRequest,
  type RequestOptions,
} from "@lyrolab/frontend-shared/orval/request"

import instance from "${instance}"

const send = createRequest(instance)

export const request = <T>(
  config: AxiosRequestConfig,
  options?: RequestOptions,
): Promise<T> => send<T>(config, options)

export type ErrorType<T> = AxiosError<T>
`

/** The options of a query, as this version of Orval writes them: `test/orval-app` compiles the result. */
const QUERY_OPTIONS =
  /(\bquery\??:[^;]*?\brequest\?: SecondParameter<typeof request>\s*\})/g

/** Two identities would share the answer kept under the address, so each one names its own key. */
const KEY_FOR_IDENTITY =
  "({ request?: { identity?: never } } | { query: { queryKey: QueryKey } })"

const reactQuery: ClientBuilder = (clients) => {
  const builder = clients["react-query"]
  return {
    ...builder,
    client: async (...operation) => {
      const made = await builder.client(...operation)
      const implementation = made.implementation.replace(
        QUERY_OPTIONS,
        `$1 & ${KEY_FOR_IDENTITY}`,
      )
      return { ...made, implementation }
    },
  }
}

const writeIfNew = (file: string, content: string) => {
  if (existsSync(file) && readFileSync(file, "utf8") === content) return
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

/** How a file imports another. */
const specifierFrom = (from: string, file: string) => {
  const path = relative(dirname(from), file)
    .replaceAll("\\", "/")
    .replace(/\.[mc]?tsx?$/, "")
  return path.startsWith(".") ? path : `./${path}`
}

/**
 * The Orval configuration of an app: React Query hooks that return the answer's data, called through
 * the axios instance that `http` exports by default, one folder per API tag, and MSW handlers that say nothing
 * by themselves. Paths start from the folder of the command.
 */
export const lyrolabOrval =
  (
    http: string,
    {
      input,
      output = "src/api/generated",
      prefix = "/api",
      override,
    }: LyrolabOrvalOptions = {},
  ): (() => Config) =>
  () => {
    const folder = resolve(output)
    const mutator = join(folder, "request.ts")
    writeIfNew(mutator, requestSource(specifierFrom(mutator, resolve(http))))
    return {
      api: {
        input: input ? resolve(input) : findDescription(process.cwd()),
        output: {
          target: join(folder, "index.ts"),
          schemas: join(folder, "model"),
          mode: "tags-split",
          client: reactQuery,
          httpClient: "axios",
          formatter: "oxfmt",
          clean: [`!**/${basename(mutator)}`],
          mock: {
            generators: [
              {
                type: "msw",
                baseUrl: addressStart(prefix),
                operationResponses: false,
                delay: false,
              },
            ],
          },
          override: {
            ...override,
            mutator: { path: mutator, name: "request" },
            namingConvention: {
              enum: "PascalCase",
              ...override?.namingConvention,
            },
            query: {
              version: 5,
              useSuspenseQuery: true,
              signal: true,
              ...override?.query,
            },
          },
        },
      },
    }
  }

export default lyrolabOrval
