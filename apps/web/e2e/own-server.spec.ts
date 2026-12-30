import { expect, test } from "@playwright/test";
import { gotoHydrated } from "./hydrated";

// The scripted server has two models: one that can use tools, and one that can't.
test("the owner's own server is connected once, and models that can't do the job can't be picked", async ({ page }) => {
  // A failed first try leaves these behind.
  await page.request.delete("/api/settings/models/background");
  await page.request.delete("/api/settings/models/server");
  await gotoHydrated(page, "/settings");
  // Not the chat model: other tests rely on the default.
  await page.getByRole("tab", { name: "Background", exact: true }).click();
  await page.locator("[data-model-maker]").getByText("My own server", { exact: true }).click();
  await expect(page.getByText("How do you pay for it?")).toHaveCount(0);
  const picker = page.locator("[data-model-picker]");
  await expect(picker).toBeDisabled();

  // Enter connects, and doesn't save the model form around it.
  const address = page.getByRole("textbox", { name: "Server address" });
  await address.fill("http://192.168.1.50:1234");
  await address.press("Enter");
  await expect(page.locator("[data-own-server]")).toContainText("LM Studio");
  await expect(page.locator("[data-own-server]")).toContainText("http://192.168.1.50:1234");

  await picker.click();
  const tiny = page.getByRole("option", { name: /Tiny Chat/ });
  await expect(tiny).toContainText("can't use tools");
  await expect(tiny).toHaveAttribute("data-disabled", "");
  await page.screenshot({ path: `${test.info().outputDir}/picker.png`, fullPage: true });
  await page.getByRole("option", { name: /Gemma 4/ }).click();
  await expect(page.getByText("costs nothing per message")).toBeVisible();
  await page.getByRole("combobox", { name: "Context size" }).click();
  await page.getByRole("option", { name: "64K tokens" }).click();
  await page.getByRole("button", { name: "Save and test" }).click();
  await expect(page.getByText(/Working · \d+ ms/)).toBeVisible();
  const { profiles } = await (await page.request.get("/api/settings/models")).json();
  expect(profiles.find((p: { role: string }) => p.role === "background")).toMatchObject({ provider: "own_server", model: "google/gemma-4", contextTokens: 65_536 });

  // Typed by hand, it is refused as well.
  const refused = await page.request.put("/api/settings/models/background", { data: { provider: "own_server", model: "tiny-chat" } });
  expect(refused.status()).toBe(400);

  await page.reload();
  await page.getByRole("tab", { name: "Background", exact: true }).click();
  await expect(page.locator("[data-own-server]")).toContainText("LM Studio");
  await expect(page.getByRole("combobox", { name: "Context size" })).toContainText("64K");
  await page.screenshot({ path: `${test.info().outputDir}/saved.png`, fullPage: true });
  await page.request.delete("/api/settings/models/background");
  await page.request.delete("/api/settings/models/server");
});
