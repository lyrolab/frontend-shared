import {
  expect,
  signInAs,
  test,
} from "@lyrolab/frontend-shared/dev-login/journeys"

test("a member signs in", async ({ page }) => {
  await signInAs(page, "member")
  await page.goto("/")
  await expect(page.getByRole("status")).toHaveText(
    "Signed in as member@example.test",
  )
})

test("an account of its own signs in", async ({ page, newMember }) => {
  const partner = await newMember()
  await signInAs(page, partner)
  await page.goto("/")
  await expect(page.getByRole("status")).toHaveText(
    `Signed in as ${partner.email}`,
  )
})
