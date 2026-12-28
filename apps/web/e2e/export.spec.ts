import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

test("a chat exports as Markdown and Word, and a project as a zip", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).first().click();
  await expect(page).toHaveURL(/\/chat\/(?!main)\w+$/);
  const box = page.getByPlaceholder("Message Pilot…");
  await box.fill("export me");
  await box.press("Enter");
  await expect(page.getByRole("log").getByText("Fake reply: export me")).toBeVisible();

  const save = async (item: string) => {
    await page.getByRole("button", { name: "Export chat" }).click();
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: item, exact: true }).click()]);
    return { name: file.suggestedFilename(), bytes: readFileSync((await file.path())!) };
  };
  const md = await save("Markdown");
  expect(md.name).toMatch(/\.md$/);
  expect(md.bytes.toString()).toContain("### You\n\nexport me");
  expect(md.bytes.toString()).toContain("### Pilot\n\nFake reply: export me");

  const docx = await save("Word (.docx)");
  expect(docx.name).toMatch(/\.docx$/);
  expect(strFromU8(unzipSync(new Uint8Array(docx.bytes))["word/document.xml"]!)).toContain("Fake reply: export me");

  // Nothing to send to yet: the menu points to setting a channel up.
  await page.getByRole("button", { name: "Export chat" }).click();
  await expect(page.getByRole("menuitem", { name: "Set up email or Telegram" })).toBeVisible();
  await page.keyboard.press("Escape");

  // The e2e instance has no Browser Run, so PDF explains itself instead of hanging.
  await page.getByRole("button", { name: "Export chat" }).click();
  await page.getByRole("menuitem", { name: "PDF", exact: true }).click();
  // .first(): the toast and its screen-reader announcement can both hold the text.
  await expect(page.getByText(/PDF export needs Browser Run/).first()).toBeVisible();

  // A project as one zip.
  const nav = page.getByRole("navigation", { name: "Chats" });
  await nav.getByRole("button", { name: "New project" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Exports");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/projects\/\w+$/);
  await page.locator("#nuxpilot-panel-project").getByRole("button", { name: "Export" }).click();
  const [zip] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Download zip" }).click()]);
  expect(zip.suggestedFilename()).toMatch(/^exports-\d{4}-\d{2}-\d{2}\.zip$/);
  const files = unzipSync(new Uint8Array(readFileSync((await zip.path())!)));
  expect(Object.keys(files)).toEqual(expect.arrayContaining(["README.md", "project.json", "sources.json", "sources.bib"]));
});
