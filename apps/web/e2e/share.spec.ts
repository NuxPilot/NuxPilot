import { expect, test } from "@playwright/test";

// Share links: make one from a chat, read it signed out, see it in Settings, turn it off.
test("a chat can be shared as a read-only link and turned off", async ({ page, browser, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).first().click();
  await expect(page).toHaveURL(/\/chat\/(?!main)\w+$/);
  const box = page.getByPlaceholder("Message Pilot…");
  await box.fill("share me");
  await box.press("Enter");
  await expect(page.getByRole("log").getByText("Fake reply: share me")).toBeVisible();

  await page.getByRole("button", { name: "Share chat" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Only the text is shared/)).toBeVisible();
  await dialog.getByRole("button", { name: "Make link" }).click();
  const url = (await dialog.getByTestId("share-url").textContent())!.trim();
  expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{32}$/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await expect(dialog.getByText(/ends .* · 0 views/)).toBeVisible();
  await page.keyboard.press("Escape");

  // Someone without an account opens it.
  const stranger = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const view = await stranger.newPage();
  const res = await view.goto(url);
  expect(res!.headers()["x-robots-tag"]).toContain("noindex");
  await expect(view.getByText("Shared chat · read only")).toBeVisible();
  await expect(view.getByText("share me", { exact: true })).toBeVisible();
  await expect(view.getByText("Fake reply: share me")).toBeVisible();
  await expect(view.getByPlaceholder(/Message/)).toHaveCount(0);

  // Settings lists it with the view; turning it off ends the link.
  await page.goto("/settings/shares");
  const row = page.locator("[data-share]").first();
  await expect(row).toContainText("opened 1 time");
  await row.getByRole("button", { name: "Turn off" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByText("No shared links.")).toBeVisible();

  await view.reload();
  await expect(view.getByText("This link isn't available")).toBeVisible();
  await stranger.close();
});
