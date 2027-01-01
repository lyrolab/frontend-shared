import type { Config, OutputOptions } from "orval"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative, resolve } from "node:path"

import { findDescription } from "./description.js"

export interface LyrolabOrvalOptions {
  /** The API's description. Default: `openapi.json` in the back-end package. */
  input?: string
  /** The folder of the generated client. Default: `src/api/generated`. */
  output?: string
  /** Orval's own options, over the preset's. */
  override?: OutputOptions["override"]
}

const RUNTIME = "@lyrolab/frontend-shared/orval/request"

const CREATED = /export\s+const\s+(\w+)\s*(?::[^=]+)?=\s*(?:\w+\.)?create\(/g

/** How a file gives its axios instance: by default, or as the one instance it creates and names. */
const importInstance = (file: string, from: string) => {
  if (!existsSync(file))
    throw new Error(
      `${file} does not exist. Pass the file that exports the axios instance.`,
    )
  const source = readFileSync(file, "utf8")
  const path = relative(dirname(from), file)
    .replaceAll("\\", "/")
    .replace(/\.[mc]?tsx?$/, "")
  const specifier = path.startsWith(".") ? path : `./${path}`
  if (/export\s+default\b|\bas\s+default\b/.test(source))
    return `import instance from "${specifier}"`
  const names = [...source.matchAll(CREATED)].map(([, name]) => name)
  if (names.length !== 1)
    throw new Error(
      `${file} names ${names.length || "no"} axios instances. Export the one of this API by default.`,
    )
  return `import { ${names[0]} as instance } from "${specifier}"`
}

// Orval reads this file to learn the options of a call, so it spells them out.
const requestSource = (
  instance: string,
) => `/** Written by the Orval preset. Do not edit it. */
import type { AxiosError, AxiosRequestConfig } from "axios"

import {
  createRequest,
  type RequestOptions,
} from "${RUNTIME}"

${instance}

const send = createRequest(instance)

export const request = <T>(
  config: AxiosRequestConfig,
  options?: RequestOptions,
): Promise<T> => send<T>(config, options)

export type ErrorType<T> = AxiosError<T>
`

const writeIfNew = (file: string, content: string) => {
  if (existsSync(file) && readFileSync(file, "utf8") === content) return
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

/**
 * The Orval configuration of an app: React Query hooks that return the answer's data, called through
 * the axios instance that `http` exports, one folder per API tag, and MSW handlers that say nothing
 * by themselves. Paths start from the folder of the command.
 */
export const lyrolabOrval =
  (
    http: string,
    { input, output = "src/api/generated", override }: LyrolabOrvalOptions = {},
  ): (() => Config) =>
  () => {
    const folder = resolve(output)
    const mutator = join(folder, "request.ts")
    writeIfNew(mutator, requestSource(importInstance(resolve(http), mutator)))
    return {
      api: {
        input: input ? resolve(input) : findDescription(process.cwd()),
        output: {
          target: join(folder, "index.ts"),
          schemas: join(folder, "model"),
          mode: "tags-split",
          client: "react-query",
          httpClient: "axios",
          formatter: "oxfmt",
          clean: [`!**/${basename(mutator)}`],
          mock: {
            generators: [
              { type: "msw", operationResponses: false, delay: false },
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
