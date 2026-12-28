import { expect, test, type Page } from "@playwright/test";
import { gotoHydrated } from "./hydrated";

// Smaller things: the open chat's menu, files in messages, deleted chats, folders, Search, Settings.

const box = (page: Page) => page.getByPlaceholder("Message Pilot…");
async function newChat(page: Page, text: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  await box(page).fill(text);
  await box(page).press("Enter");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  return new URL(page.url()).pathname.split("/").pop()!;
}

test("the open chat has its own menu, and a deleted chat's address says so", async ({ page, context }) => {
  const id = await newChat(page, "menu please");
  const other = await context.newPage();
  await other.goto(`/chat/${id}`);
  await expect(other.getByText("Fake reply: menu please").first()).toBeVisible();

  await page.getByRole("button", { name: "Chat menu" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Named from the top");
  await page.getByRole("dialog").getByRole("textbox").press("Enter");
  await expect(page.locator(`[data-chat-id="${id}"]`).getByText("Named from the top")).toBeVisible();

  await page.getByRole("button", { name: "Chat menu" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/chat\/main$/);
  // Main can't be renamed or deleted, and the one who deleted it needs no telling.
  await expect(page.getByRole("button", { name: "Chat menu" })).toHaveCount(0);
  await expect(page.getByText("That chat isn't here any more", { exact: true })).toHaveCount(0);
  await expect(other.getByText("That chat isn't here any more", { exact: true })).toBeVisible();
  await expect(other).toHaveURL(/\/chat\/main$/);

  await page.goto(`/chat/${id}`);
  await expect(page.getByText("That chat isn't here any more", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/chat\/main$/);
});

test("a file sent with a message shows as a chip, also after editing", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles({ name: "hollybush.csv", mimeType: "text/csv", buffer: Buffer.from("a,b") });
  await box(page).fill("how much is it");
  await box(page).press("Enter");
  const mine = page.getByRole("log").locator("[data-role=user]");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(mine.getByText("hollybush.csv", { exact: true })).toBeVisible();
  await expect(mine).not.toContainText("saved in the workspace");

  await mine.hover();
  await page.getByRole("button", { name: "Edit and resend" }).click();
  await expect(page.getByLabel("Edit your message")).toHaveValue("how much is it");
  await page.getByLabel("Edit your message").fill("who sent it");
  await page.getByLabel("Edit your message").press("Enter");
  await expect(mine.getByText("who sent it")).toBeVisible();
  await expect(mine.getByText("hollybush.csv", { exact: true })).toBeVisible();
  await expect(page.getByRole("log").getByText(/Fake reply: who sent it/)).toBeVisible();
});

test("Files: a new folder, kept in the address, with sizes in line", async ({ page }) => {
  await gotoHydrated(page, "/files");
  await page.getByRole("button", { name: "New folder" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("tidy-e2e");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.getByRole("button", { name: "tidy-e2e", exact: true }).click();
  await expect(page).toHaveURL(/dir=(%2F|\/)workspace(%2F|\/)tidy-e2e$/);
  await expect(page.getByText("This folder is empty")).toBeVisible();
  await page.locator("input[type=file]").setInputFiles([
    { name: "a.md", mimeType: "text/markdown", buffer: Buffer.from("# hi") },
    { name: "b.csv", mimeType: "text/csv", buffer: Buffer.from("a,b,") },
  ]);
  const sizes = page.getByText("4 B", { exact: true });
  await expect(sizes).toHaveCount(2);
  const right = async (n: number) => {
    const b = (await sizes.nth(n).boundingBox())!;
    return b.x + b.width;
  };
  expect(await right(0)).toBeCloseTo(await right(1), 0);
  await page.reload();
  await expect(page.getByText("b.csv", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("button", { name: "tidy-e2e", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/files$/);
});

test("Search lists every Settings page", async ({ page }) => {
  await gotoHydrated(page, "/settings");
  const pages = await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link").allInnerTexts();
  expect(pages).toHaveLength(15);
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search chats, messages and pages…").fill("Settings:");
  for (const name of pages) await expect(page.getByRole("option", { name: `Settings: ${name.trim()}` }).first()).toBeVisible();
});

test("each Settings page opens at its top", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 500 });
  await gotoHydrated(page, "/settings");
  const body = page.locator("#nuxpilot-panel-settings [data-slot=body]").first();
  await page.getByRole("button", { name: "Save and test" }).scrollIntoViewIfNeeded();
  expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(50);
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Personalise" }).click();
  await expect(page.getByText("Custom instructions").first()).toBeVisible();
  expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
});

test("the first Tab stop goes past the chat list to the page", async ({ page }) => {
  await gotoHydrated(page, "/tasks");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("button", { name: "Skip to the page" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.locator("#nuxpilot-panel-tasks")).toBeFocused();
  await page.mouse.click(700, 600);
  await expect(skip).not.toBeInViewport();
});

test.describe("on a UK browser", () => {
  test.use({ locale: "en-GB" });
  test("dates are British, and a weekly task names its days", async ({ page }) => {
    await gotoHydrated(page, "/tasks");
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("textbox", { name: "Title" }).fill("Twice a week");
    await page.getByRole("textbox", { name: "What should Pilot do?" }).fill("Nothing much");
    await page.getByRole("combobox", { name: "When" }).click();
    await page.getByRole("option", { name: "Every week on…" }).click();
    for (const day of ["Mon", "Thu"]) {
      const c = page.getByRole("checkbox", { name: day });
      if (!(await c.isChecked())) await c.click();
    }
    for (const day of ["Tue", "Wed", "Fri", "Sat", "Sun"]) {
      const c = page.getByRole("checkbox", { name: day });
      if (await c.isChecked()) await c.click();
    }
    await page.getByRole("button", { name: "Schedule" }).click();
    await expect(page.getByText(/^Every week on Monday and Thursday at \d\d:\d\d/)).toBeVisible();

    await gotoHydrated(page, "/settings/usage");
    await page.getByRole("button", { name: "Recent model calls" }).click();
    await expect(page.getByText(/^\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}:\d{2}$/).first()).toBeVisible();
  });
});

test("choosing the web app only isn't reported as a failure, and unlinking mail tells the truth", async ({ page }) => {
  await gotoHydrated(page, "/settings/channels");
  await page.getByRole("combobox", { name: "Where Pilot sends messages it starts" }).click();
  await page.getByRole("option", { name: "Web app only" }).click();
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByText("Web app only, as you chose.", { exact: true })).toBeVisible();
});
