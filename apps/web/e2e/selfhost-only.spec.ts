import { expect, test } from "@playwright/test";
import { gotoHydrated } from "./hydrated";

test.skip(!process.env.E2E_SELFHOST, "Only what differs on a self-hosted copy");

test("a self-hosted copy offers no Cloudflare models", async ({ page }) => {
  await gotoHydrated(page, "/settings");
  const makers = page.locator("[data-model-maker]");
  await expect(makers.getByText("DeepSeek", { exact: true })).toBeVisible();
  await expect(makers.getByText("Cloudflare", { exact: true })).toHaveCount(0);
  await expect(makers.getByRole("radio", { checked: true })).toHaveCount(1);
  await expect(page.getByText("Cloudflare credits")).toHaveCount(0);
  await expect(page.getByPlaceholder("Paste your key", { exact: true })).toBeVisible();
});

test("a self-hosted copy can search the web", async ({ page }) => {
  await gotoHydrated(page, "/");
  const composer = page.getByRole("textbox").last();
  await composer.fill('[tool:web_search {"query":"Mona Lisa painter"}]');
  await composer.press("Enter");
  const reply = page.getByText(/Fake reply: done/);
  await expect(reply).toBeVisible({ timeout: 60_000 });
  await expect(reply).toContainText(/web_search: \d+ results? for/);
});
