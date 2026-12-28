import { expect, test } from "@playwright/test";

const prompt = (page: import("@playwright/test").Page) => page.getByPlaceholder("Message Pilot…");

async function send(page: import("@playwright/test").Page, text: string) {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
}

test("the main chat streams a reply and keeps it after a reload", async ({ page }) => {
  await page.goto("/");
  await send(page, "hello from e2e");
  await expect(page.getByRole("log").getByText("Fake reply: hello from e2e")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("log").getByText("Fake reply: hello from e2e")).toBeVisible();
  await expect(page.getByRole("log").getByText("hello from e2e", { exact: true })).toBeVisible();
});

test("a new chat answers and is named by the model", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/); // the new chat, not Main
  await send(page, "plan a picnic");
  await expect(page.getByRole("log").getByText("Fake reply: plan a picnic")).toBeVisible();
  // The background model titles a chat after its first reply.
  await expect(page.getByRole("navigation").getByRole("link", { name: /^Fake chat title.*plan a picnic/ })).toBeVisible();
});

test("an attached image is stored, shown, and still there after a reload", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  // A 1x1 PNG. Chat images are uploaded to R2 first; the message keeps only an r2: link.
  const dot = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles({ name: "dot.png", mimeType: "image/png", buffer: dot });
  await send(page, "what is in this picture");
  const log = page.getByRole("log");
  await expect(log.getByText("Fake reply: what is in this picture")).toBeVisible();
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    const img = log.getByRole("img", { name: "dot.png" });
    await expect(img).toHaveAttribute("src", /\/blob\?key=c%2F/);
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1);
  }
});

test("a chat can be archived, unarchived and deleted from the sidebar", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  await send(page, "remember the milk");
  await expect(page.getByRole("log").getByText("Fake reply: remember the milk")).toBeVisible();

  const nav = page.getByRole("navigation", { name: "Chats" });
  const row = nav.locator(`[data-chat-id="${id}"]`);
  // The open chat shows its ⋯ button without hovering.
  await expect(row.getByRole("button", { name: "Chat actions" })).toBeVisible();

  await row.getByRole("button", { name: "Chat actions" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(page.getByText("Archived", { exact: true }).first()).toBeVisible();
  // Still open, now marked archived, and listed under Archived.
  await expect(page.getByRole("button", { name: "Unarchive" })).toBeVisible();
  await expect(nav.getByRole("button", { name: /Archived/ })).toHaveAttribute("aria-expanded", "true");

  await page.getByRole("button", { name: "Unarchive" }).click();
  await expect(page.getByRole("button", { name: "Unarchive" })).toHaveCount(0);

  // Right-click opens the same menu.
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/chat\/main$/);
  await expect(row).toHaveCount(0);
});
