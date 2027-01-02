import { pathToFileURL } from "node:url"

/** The default export of a TypeScript file, which Node reads by itself. */
export const importDefault = async <Value>(file: string) => {
  // Node reads TypeScript in a package without a "type" all the same, and says so on every run.
  const { emitWarning } = process
  process.emitWarning = ((warning: string, ...rest: unknown[]) => {
    const [options] = rest as [{ code?: string } | undefined]
    if (options?.code !== "MODULE_TYPELESS_PACKAGE_JSON")
      Reflect.apply(emitWarning, process, [warning, ...rest])
  }) as typeof emitWarning
  const module = (await import(pathToFileURL(file).href).finally(() => {
    process.emitWarning = emitWarning
  })) as { default?: Value }
  if (!module.default) throw new Error(`${file} has no default export`)
  return module.default
}
