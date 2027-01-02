import {
  expect,
  picture,
  serviceOf,
  test,
} from "@lyrolab/frontend-shared/journeys"
import { randomUUID } from "node:crypto"

const clock = () => `${serviceOf("backend").url}/api/clock`

test.beforeEach(async ({ page }) => {
  await page.goto(`/?book=${randomUUID()}`)
})

test(
  "a note is dated from the day it is written",
  { tag: "@clock" },
  async ({ page, request }) => {
    await request.put(clock(), { data: { now: "2031-02-03T12:00:00Z" } })
    try {
      await page.getByLabel("Note").fill("Call Noa")
      await page.getByRole("button", { name: "Add" }).click()
      await expect(page.getByRole("listitem")).toHaveText("2031-02-03Call Noa")
    } finally {
      await request.put(clock(), { data: {} })
    }
  },
)

test("a note is still there after a reload", async ({ page }) => {
  await expect(page.getByRole("status")).toHaveText("No note yet")
  if (process.env.E2E_STATE === "picture-new") await picture(page, "empty")
  await page.getByLabel("Note").fill("Buy milk")
  await page.getByRole("button", { name: "Add" }).click()
  await expect(page.getByRole("listitem")).toContainText("Buy milk")
  await page.reload()
  await expect(page.getByRole("listitem")).toContainText("Buy milk")
  await picture(page, "one-note", { mask: [page.locator("time")] })
})

test("a note without words is refused", async ({ page }) => {
  await page.getByRole("button", { name: "Add" }).click()
  await expect(page.getByRole("status")).toHaveText("A note needs some words")
})

test("the project's own account signs in", async ({ request }) => {
  const password = process.env.NOTES_PASSWORD
  test.skip(!password, "the account comes with E2E_ENV")
  const address = `${serviceOf("backend").url}/api/session`
  const answer = await request.post(address, { data: { password } })
  expect(await answer.json()).toEqual({})
})
