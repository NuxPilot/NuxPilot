import { expect, test } from "@playwright/test";
import { gotoHydrated } from "./hydrated";

test("Settings shows the three levels of web search, what they cost and which is in use", async ({ page }) => {
  await gotoHydrated(page, "/settings/start");
  const item = page.locator("[data-item=search]");
  await expect(item.locator("[data-level=basic]")).toContainText("In use");
  await expect(item.locator("[data-level=firecrawl]")).toContainText("about 500 searches a month");
  await item.getByRole("link", { name: "Choose" }).click();

  await expect(page).toHaveURL(/\/settings\/search$/);
  await expect(page).toHaveTitle("Web search · NuxPilot");
  await expect(page.locator("[data-level=basic]")).toHaveAttribute("data-in-use", "true");
  await expect(page.getByText("Your AI model key doesn't cover web search")).toBeVisible();
  await expect(page.locator("[data-level=firecrawl]").getByRole("button", { name: "Connect" })).toBeEnabled();
  await expect(page.locator("[data-level=full]").getByRole("link", { name: "Open AI Gateway" })).toHaveAttribute("href", /^https:\/\/dash\.cloudflare\.com\//);
});

test("a Firecrawl sign-in this NuxPilot didn't start connects nothing", async ({ page }) => {
  await gotoHydrated(page, "/settings/search?state=not-ours&code=x");
  await expect(page.getByText("This sign-in is no longer valid").first()).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/search$/);
  await expect(page.locator("[data-level=firecrawl]").getByRole("button", { name: "Connect" })).toBeEnabled();
});

test("a connector's key can go in a header of its own", async ({ page }) => {
  await gotoHydrated(page, "/settings/connectors");
  await page.getByLabel("Name", { exact: true }).fill("Exa");
  await page.getByLabel("URL").fill("https://exa.invalid/mcp");
  await page.getByLabel("Header name").fill("x-api-key");
  await page.getByRole("button", { name: "Add connector" }).click();
  await expect(page.getByText("Enter the key that goes in that header.").first()).toBeVisible();
  await expect(page.getByText("No connectors yet.")).toBeVisible();
});
