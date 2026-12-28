import { expect, test } from "@playwright/test";
import { gotoHydrated } from "./hydrated";

test("tabs name the page and NuxPilot, icon buttons explain themselves, setup shows a checklist", async ({ page }) => {
  await gotoHydrated(page, "/files");
  await expect(page).toHaveTitle("Files · NuxPilot");

  // A chat's tab carries its title once known; Main is always "Main".
  await gotoHydrated(page, "/chat/main");
  await expect(page).toHaveTitle(/ · NuxPilot$/);
  await page.getByRole("button", { name: "Attach files" }).hover();
  await expect(page.getByRole("tooltip").filter({ hasText: "Attach files" }).first()).toBeVisible();

  await gotoHydrated(page, "/settings/start");
  await expect(page).toHaveTitle("Getting started · NuxPilot");
  const list = page.locator("[data-checklist]");
  for (const id of ["model", "passkey", "budget", "timezone", "channel", "search", "email", "instructions"]) {
    await expect(list.locator(`[data-item=${id}]`)).toBeVisible();
  }
  // The e2e owner has no passkey: that step links to Security.
  await list.locator("[data-item=passkey]").getByRole("link", { name: "Add a passkey" }).click();
  await expect(page).toHaveURL(/\/settings\/security/);
});
