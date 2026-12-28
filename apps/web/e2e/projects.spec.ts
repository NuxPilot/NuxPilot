import { expect, type Page, test } from "@playwright/test";

const prompt = (page: Page) => page.getByPlaceholder("Message Pilot…");

test("a project groups chats, keeps instructions, and deleting it keeps its chats", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Chats" });
  // The chat header's link back to its project.
  const headerLink = page.locator("#nuxpilot-panel-chat").getByRole("link", { name: "Heat pumps" });

  // Create from the sidebar.
  await nav.getByRole("button", { name: "New project" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Heat pumps");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/projects\/\w+$/);
  const projectId = new URL(page.url()).pathname.split("/").pop()!;
  await expect(nav.locator(`[data-project-id="${projectId}"]`)).toContainText("Heat pumps");
  await expect(page.getByText("/workspace/projects/heat-pumps")).toBeVisible();

  // Instructions persist.
  await page.getByLabel("Project instructions").fill("UK prices only.");
  await page.getByRole("button", { name: "Save instructions" }).click();
  await page.reload();
  await expect(page.getByLabel("Project instructions")).toHaveValue("UK prices only.");

  // A chat started here belongs to the project.
  await page.getByRole("button", { name: "New chat" }).last().click();
  await expect(page).toHaveURL(/\/chat\/(?!main)\w+$/);
  const chatId = new URL(page.url()).pathname.split("/").pop()!;
  await expect(headerLink).toBeVisible();
  await prompt(page).fill("running costs?");
  await prompt(page).press("Enter");
  await expect(page.getByRole("log").getByText("Fake reply: running costs?")).toBeVisible();
  const row = nav.locator(`[data-chat-id="${chatId}"]`);
  await expect(row).toBeVisible();

  // Move it out of the project, then back in.
  await row.getByRole("button", { name: "Chat actions" }).click();
  await page.getByRole("menuitem", { name: "Move to project" }).click();
  await page.getByRole("menuitem", { name: "No project" }).click();
  await expect(headerLink).toHaveCount(0);
  await row.getByRole("button", { name: "Chat actions" }).click();
  await page.getByRole("menuitem", { name: "Move to project" }).click();
  await page.getByRole("menuitem", { name: "Heat pumps" }).click();
  await expect(headerLink).toBeVisible();

  // The project page lists it; deleting the project keeps the chat.
  await headerLink.click();
  await expect(page.locator("#nuxpilot-panel-project").locator(`a[href="/chat/${chatId}"]`)).toBeVisible();
  await page.locator("#nuxpilot-panel-project").getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Delete project" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete project" }).click();
  await expect(page).toHaveURL(/\/chat\/main$/);
  await expect(nav.locator(`[data-project-id="${projectId}"]`)).toHaveCount(0);
  await expect(row).toBeVisible();
});
