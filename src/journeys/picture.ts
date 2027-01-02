import { expect, test, type Locator, type Page } from "@playwright/test"
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { readContext } from "../e2e/context.js"
import { credentialIn } from "../e2e/credentials.js"
import { changeFiles } from "../e2e/results.js"

export interface PictureOptions {
  /** What changes from one run to the next, such as a date. */
  mask?: Locator[]
  /** The whole page, not only what the window shows. */
  fullPage?: boolean
}

/**
 * Saves what the page shows, at a moment worth seeing. The nightly also compares it with the
 * reference in the feature's `pictures/`. A difference is reported, and the journey goes on.
 */
export const picture = async (
  page: Page,
  name: string,
  options: PictureOptions = {},
): Promise<void> => {
  const info = test.info()
  const { results, compare, credentials } = readContext()
  const feature = basename(dirname(info.file))
  const variable = credentialIn(`${feature}/${name}`, credentials)
  if (variable)
    throw new Error(
      `The name of this picture, or of its feature, has the value of ${variable} in it, and the nightly publishes it: choose another name`,
    )
  if (!/^[\w-]+$/.test(name))
    throw new Error(
      `${name} is not a name for a picture: use letters, digits and -`,
    )
  const saved = join(results, "pictures", feature, `${name}.png`)
  await page.screenshot({
    path: saved,
    animations: "disabled",
    caret: "hide",
    ...options,
  })
  if (!compare) return

  const files = changeFiles(results, feature, name)
  // The first try of this journey may have left some.
  for (const file of Object.values(files)) rmSync(file, { force: true })
  mkdirSync(dirname(files.now), { recursive: true })
  const reference = info.snapshotPath(`${name}.png`, { kind: "screenshot" })
  if (!existsSync(reference)) {
    copyFileSync(saved, files.now)
    return
  }
  const before = info.attachments.length
  try {
    await expect(page).toHaveScreenshot(`${name}.png`, options)
  } catch {
    const made = (suffix: string) =>
      info.attachments
        .slice(before)
        .find((attachment) => attachment.name.endsWith(suffix))?.path
    const difference = made("-diff.png")
    copyFileSync(reference, files.reference)
    copyFileSync(made("-actual.png") ?? saved, files.now)
    if (difference) copyFileSync(difference, files.difference)
  }
}
