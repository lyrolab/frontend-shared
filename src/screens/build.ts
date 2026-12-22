import { join } from "node:path"
import { build, version } from "vite"

/**
 * Builds the app as one file, in Vite's `screens` mode: a page then loads in one request
 * instead of hundreds, and its components keep the names coverage looks for.
 */
export const buildApp = async (root: string, outDir: string) => {
  if (Number.parseInt(version, 10) < 8)
    throw new Error(`Building the app takes Vite 8, not ${version}`)
  await build({
    root,
    mode: "screens",
    logLevel: "error",
    build: {
      outDir,
      emptyOutDir: true,
      reportCompressedSize: false,
      chunkSizeWarningLimit: Number.POSITIVE_INFINITY,
      rolldownOptions: {
        input: join(root, "index.html"),
        output: { codeSplitting: false, keepNames: true },
      },
    },
  })
}
