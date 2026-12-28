import { expect, test } from "@playwright/test";
import { gotoHydrated } from "./hydrated";

test("model settings have a tab per job, and a chat can pick its own model", async ({ page }) => {
  await gotoHydrated(page, "/settings");
  for (const tab of ["Chat", "Chat backup", "Background", "Background backup", "Images"]) {
    await expect(page.getByRole("tab", { name: tab, exact: true })).toBeVisible();
  }
  await page.getByRole("tab", { name: "Chat backup" }).click();
  await expect(page.getByText("Takes over when the chat model fails")).toBeVisible();
  await expect(page.getByText("Not set")).toBeVisible();
  // Nothing saved yet: nothing to test or remove.
  await expect(page.getByRole("button", { name: "Test current" })).toHaveCount(0);

  await gotoHydrated(page, "/chat/main");
  await page.getByRole("button", { name: /^Model: / }).click();
  await expect(page.getByText("Model for this chat").first()).toBeVisible();
  await expect(page.getByText("affects only this chat")).toBeVisible();
});

test("a DeepSeek key lists its models to pick from, and another job can use the same key", async ({ page }) => {
  // A failed first try leaves its models saved; a retry has to start without them.
  for (const role of ["background_fallback", "vision"]) {
    expect((await page.request.delete(`/api/settings/models/${role}`)).ok()).toBe(true);
  }
  // Reloading the saved models is slower than testing one: the result must still be there after.
  await page.route((url) => url.pathname === "/api/settings/models", async (route) => {
    await new Promise((done) => setTimeout(done, 1000));
    await route.continue();
  });
  await gotoHydrated(page, "/settings");
  // The backups: other tests rely on the chat model being the default.
  await page.getByRole("tab", { name: "Background backup" }).click();
  await page.getByRole("radio", { name: /^DeepSeek/ }).click({ force: true });
  const picker = page.locator("[data-model-picker]");
  await expect(picker).toBeDisabled();
  await page.getByPlaceholder("Paste your key").fill("sk-e2e-not-a-real-key-7777");
  await expect(picker).toBeEnabled();
  await picker.click();
  await page.getByRole("option", { name: /DeepSeek-V4-Pro/ }).click();
  await expect(page.getByText("Counted at $1.32 in and $3.96 out")).toBeVisible();
  await page.getByRole("button", { name: "Save and test" }).click();
  await expect(page.getByPlaceholder("Saved (…7777); leave empty to use it")).toBeVisible();
  await expect(page.getByText(/^Working · /)).toBeVisible();

  await page.getByRole("tab", { name: "Images" }).click();
  await page.getByRole("radio", { name: /^DeepSeek/ }).click({ force: true });
  await expect(page.getByPlaceholder("Saved (…7777); leave empty to use it")).toBeVisible();
  await expect(picker).toBeEnabled();
  await picker.click();
  // Only models that can see are offered here.
  await expect(page.getByRole("option", { name: /DeepSeek-V4.1-Flash/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /DeepSeek-V4-Pro/ })).toHaveCount(0);
  await page.getByRole("option", { name: /DeepSeek-V4.1-Flash/ }).click();
  await page.getByRole("button", { name: "Save and test" }).click();
  // Only a saved model has this button, so the reload has arrived.
  await expect(page.getByRole("button", { name: "Test current" })).toBeVisible();
  await expect(page.getByText(/^Working · /)).toBeVisible();

  for (const tab of ["Images", "Background backup"]) {
    await page.getByRole("tab", { name: tab }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByText("Not set")).toBeVisible();
  }
});

test("memory has two parts, every change is listed with what changed, and can be restored", async ({ page }) => {
  await gotoHydrated(page, "/settings/memory");
  await expect(page.getByText("Memory: about you")).toBeVisible();
  await expect(page.getByText(/'s notes$/).first()).toBeVisible();

  const about = page.getByRole("textbox", { name: "Memory about you" });
  // Wait for each save to reach the server, and open the page afresh between them: after a save
  // the page reloads memory and refills the box, which could overwrite text typed meanwhile.
  const save = () => Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/settings/memory/memory") && r.request().method() === "PUT" && r.ok()),
    page.getByRole("button", { name: "Save memory" }).click(),
  ]);
  await about.fill("Lives in Leeds\nLikes tea");
  await save();
  await gotoHydrated(page, "/settings/memory");
  await expect(about).toHaveValue("Lives in Leeds\nLikes tea");
  await about.fill("Lives in York\nLikes tea");
  await save();

  await gotoHydrated(page, "/learned#memory");
  await expect(page.getByRole("heading", { name: "Memory changes" })).toBeVisible();
  // Other tests write memory too (in parallel), so find this test's change by its text.
  const york = page.locator("[data-version]").filter({ hasText: "+ Lives in York" }).filter({ hasText: "− Lives in Leeds" });
  await expect(york).toContainText("You edited it");

  // Put the version before it back: it becomes a new "restored" change.
  const leeds = page.locator("[data-version]").filter({ hasText: "You edited it" }).filter({ hasText: "+ Lives in Leeds" }).first();
  await leeds.getByRole("button", { name: /Restore/ }).click();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.locator("[data-version]").filter({ hasText: "You restored an earlier version" }).filter({ hasText: "+ Lives in Leeds" }).first()).toBeVisible();

  await gotoHydrated(page, "/settings/memory");
  await expect(page.getByRole("textbox", { name: "Memory about you" })).toHaveValue("Lives in Leeds\nLikes tea");
});
