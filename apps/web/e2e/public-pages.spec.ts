import { expect, test } from "@playwright/test";

// Meta's checker and strangers read these signed out; everything else still asks for sign-in.
test("the privacy and data deletion pages open without signing in", async ({ browser }) => {
  const stranger = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await stranger.newPage();
  const res = await page.goto("/privacy");
  expect(res!.status()).toBe(200);
  // In the HTML itself, for checkers that don't run scripts.
  expect(await res!.text()).toContain("If you message the assistant");
  await expect(page).toHaveTitle("Privacy policy · NuxPilot");
  await page.getByRole("link", { name: "data deletion page" }).click();
  await expect(page).toHaveURL(/\/data-deletion$/);
  await expect(page.getByRole("heading", { name: "How to delete your data" })).toBeVisible();
  // Straight to the address too, with no redirect.
  expect((await stranger.request.get("/data-deletion", { maxRedirects: 0 })).status()).toBe(200);
  await page.goto("/settings/channels");
  await expect(page).toHaveURL(/\/login/);
  await stranger.close();
});
