import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { runCommand } from "./command.js"
import { changeFiles, listChanges } from "./results.js"

/** The artifact that holds the files of a nightly. */
export const ARTIFACT = "e2e-report"

/** `<number>`, or the address of the run's page. */
const readRun = (run: string) => {
  const [, repository, number] =
    /^(?:https:\/\/[^/]+\/([^/]+\/[^/]+)\/actions\/runs\/)?(\d+)(?:[/?#].*)?$/.exec(
      run,
    ) ?? []
  if (!number)
    throw new Error(`${run} is neither the number nor the address of a run`)
  return [number, ...(repository ? ["--repo", repository] : [])]
}

/** Makes the new pictures of a nightly the references, those of some features or all of them. */
export const acceptPictures = async (
  e2e: string,
  run: string,
  features: string[],
  signal: AbortSignal,
) => {
  const folder = mkdtempSync(join(tmpdir(), "e2e-accept-"))
  try {
    const args = ["run", "download", ...readRun(run)]
    const { code } = await runCommand(
      ["gh", ...args, "--name", ARTIFACT, "--dir", folder],
      { cwd: e2e, signal },
    )
    if (code !== 0) throw new Error("The pictures could not be downloaded")
    const accepted: string[] = []
    for (const { feature, name } of listChanges(folder)) {
      if (features.length > 0 && !features.includes(feature)) continue
      const home = join(e2e, "features", feature)
      if (!existsSync(home)) continue
      mkdirSync(join(home, "pictures"), { recursive: true })
      const reference = join(home, "pictures", `${name}.png`)
      copyFileSync(changeFiles(folder, feature, name).now, reference)
      accepted.push(relative(e2e, reference))
    }
    return accepted
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}
