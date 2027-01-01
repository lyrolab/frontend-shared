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
  const written = new Map<string, string>()
  const textOf = (file: string) => written.get(file) ?? ts.sys.readFile(file)
  const service = ts.createLanguageService({
    getCompilationSettings: () => options,
    getCurrentDirectory: () => dirname(configFile),
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    getScriptFileNames: () => [
      ...new Set([...config.fileNames, ...files, ...written.keys()]),
    ],
    // Only the files this script writes change, and their text tells.
    getScriptVersion: (file) => written.get(file) ?? "",
    getScriptSnapshot: (file) => {
      const text = textOf(file)
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
    },
    readFile: textOf,
    fileExists: (file) => written.has(file) || ts.sys.fileExists(file),
    directoryExists: (path) =>
      ts.sys.directoryExists(path) ||
      [...written.keys()].some((file) => file.startsWith(`${path}/`)),
    getDirectories: ts.sys.getDirectories,
    realpath: ts.sys.realpath,
  })
  /** The program once these files say this. */
  const compile = (changes: ReadonlyMap<string, string> = new Map()) => {
    written.clear()
    for (const [file, text] of changes) written.set(file, text)
    return service.getProgram()!
  }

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
    compile,
    /** What a file of the last program says without its unused imports. */
    withoutUnusedImports: (file: string) => {
      const [changes] = service.organizeImports(
        {
          type: "file",
          fileName: file,
          mode: ts.OrganizeImportsMode.RemoveUnused,
        },
        ts.getDefaultFormatCodeSettings("\n"),
        {},
      )
      return (changes?.textChanges ?? []).reduceRight(
        (text, { span, newText }) =>
          text.slice(0, span.start) +
          newText +
          text.slice(ts.textSpanEnd(span)),
        textOf(file)!,
      )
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
