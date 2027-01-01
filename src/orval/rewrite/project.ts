import { existsSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import ts from "typescript"

/** A project's TypeScript program, with the files this script is about to write. */
export const openProject = (folder: string, files: string[]) => {
  const configFile = ts.findConfigFile(folder, existsSync)
  if (!configFile) throw new Error(`${folder} has no tsconfig.json`)
  const config = ts.getParsedCommandLineOfConfigFile(configFile, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: ({ messageText }) => {
      throw new Error(ts.flattenDiagnosticMessageText(messageText, "\n"))
    },
  })!
  const options = { ...config.options, noEmit: true }
  const host = ts.createCompilerHost(options, true)
  const written = new Map<string, string>()
  const parsed = new Map<string, { text: string; file: ts.SourceFile }>()
  const { fileExists, readFile, getSourceFile } = host
  host.fileExists = (file) => written.has(file) || fileExists(file)
  const { directoryExists } = host
  host.directoryExists = (path) =>
    directoryExists?.(path) ||
    [...written.keys()].some((file) => file.startsWith(`${path}/`))
  host.readFile = (file) => written.get(file) ?? readFile(file)
  host.getSourceFile = (file, languageVersion, ...rest) => {
    const text = written.get(file)
    const known = parsed.get(file)
    if (known && (text === undefined || known.text === text)) return known.file
    const source =
      text === undefined
        ? getSourceFile(file, languageVersion, ...rest)
        : ts.createSourceFile(file, text, languageVersion, true)
    if (source) parsed.set(file, { text: source.text, file: source })
    return source
  }

  let program: ts.Program | undefined
  const aliases = Object.entries(options.paths ?? {}).flatMap(
    ([alias, [target]]) =>
      alias.endsWith("/*") && target?.endsWith("/*")
        ? {
            alias: alias.slice(0, -1),
            folder: join(dirname(configFile), target.slice(0, -1)),
          }
        : [],
  )
  return {
    files: config.fileNames,
    /** The program once these files say this. */
    compile: (changes: ReadonlyMap<string, string> = new Map()) => {
      written.clear()
      for (const [file, text] of changes) written.set(file, text)
      program = ts.createProgram({
        rootNames: [
          ...new Set([...config.fileNames, ...files, ...changes.keys()]),
        ],
        options,
        host,
        oldProgram: program,
      })
      return program
    },
    /** How one file imports another: by the project's alias, or from where it is. */
    specifier: (from: string, to: string) => {
      const target = to.replace(/(\/index)?\.tsx?$/, "")
      const known = aliases.find(({ folder: under }) =>
        target.startsWith(under),
      )
      if (known) return known.alias + target.slice(known.folder.length)
      const path = relative(dirname(from), target)
      return path.startsWith(".") ? path : `./${path}`
    },
  }
}
