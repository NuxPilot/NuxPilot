import { approvalPrompt } from "@nuxpilot/shared";
import { expect, test } from "@playwright/test";
import { gotoHydrated } from "./hydrated";

// Small things that looked broken: ratings, previews, menus, the task form, light and dark.

test("a rating is still marked after a reload, and the chat list shows plain text", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  await page.getByPlaceholder("Message Pilot…").fill("**Biscuit** needs a `walk`");
  await page.getByPlaceholder("Message Pilot…").press("Enter");
  const bad = page.getByRole("button", { name: "Bad answer" });
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/feedback") && r.request().method() === "POST" && r.ok());
  await bad.click();
  await saved;
  await page.reload();
  await expect(bad).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Good answer" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("navigation").getByText("Fake reply: Biscuit needs a walk")).toBeVisible();

  // One that can't be saved doesn't stay marked.
  await page.route("**/api/feedback", (route) => route.fulfill({ status: 500, json: {} }));
  await page.getByRole("button", { name: "Good answer" }).click();
  await expect(page.getByText("Could not save your rating", { exact: true })).toBeVisible();
  await expect(bad).toHaveAttribute("aria-pressed", "true");
});

test("the page takes clicks right after a choice in a drop-down, even when animations are slow", async ({ page }) => {
  await gotoHydrated(page, "/settings/channels");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Animation.enable");
  const speed = (playbackRate: number) => cdp.send("Animation.setPlaybackRate", { playbackRate });
  const blocked = () => page.evaluate(() => getComputedStyle(document.body).pointerEvents === "none");

  await page.getByRole("combobox", { name: "Where Pilot sends messages it starts" }).click();
  const choice = page.getByRole("option", { name: "Web app only" });
  await choice.hover();
  await expect.poll(blocked).toBe(true);
  // As in a window that isn't in front: a 0.1 s fade takes 10 s.
  await speed(0.01);
  await choice.click();
  await expect.poll(blocked, { timeout: 1500 }).toBe(false);
  await expect(page.getByRole("combobox", { name: "Where Pilot sends messages it starts" })).toContainText("Web app only");

  await speed(1);
  await page.locator("[aria-haspopup=menu]").last().click();
  const item = page.getByRole("menuitem", { name: "Settings" });
  await item.hover();
  await expect.poll(blocked).toBe(true);
  await speed(0.01);
  await item.click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect.poll(blocked, { timeout: 1500 }).toBe(false);
});

test("a reply without words says so, also after a reload", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  await page.getByPlaceholder("Message Pilot…").fill("[no words] [tool:list_tasks {}]");
  await page.getByPlaceholder("Message Pilot…").press("Enter");
  const said = page.getByRole("log").getByText(/^I stopped before writing an answer/);
  await expect(said).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await page.reload();
  await expect(said).toHaveCount(1);
});

test("a table keeps short words whole", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  await page.getByPlaceholder("Message Pilot…").fill("tables");
  await page.getByPlaceholder("Message Pilot…").press("Enter");
  await expect(page.getByRole("log").getByText("Fake reply: tables")).toBeVisible();
  const lines = await page.getByRole("log").locator(".md").last().evaluate((md) => {
    const long = "Grants of up to nine thousand pounds towards the cost and installation of a heat pump. ".repeat(6);
    md.innerHTML = `<table><tbody>${["Scotland", "Northern Ireland"].map((n) => `<tr><td><span>${n}</span></td><td>${long}</td></tr>`).join("")}</tbody></table>`;
    return [...md.querySelectorAll("span")].map((s) => s.getClientRects().length);
  });
  expect(lines[0]).toBe(1);
  expect(lines[1]).toBeLessThanOrEqual(2);
});

test("Edit on a task far down the page brings the form into view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await gotoHydrated(page, "/tasks");
  for (const n of [1, 2, 3, 4]) {
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("textbox", { name: "Title" }).fill(`Far down ${n}`);
    await page.getByRole("textbox", { name: "What should Pilot do?" }).fill("Nothing much");
    await page.getByRole("button", { name: "Schedule" }).click();
    await expect(page.getByText(`Far down ${n}`, { exact: true })).toBeVisible();
  }
  const menus = page.getByRole("button", { name: "Task actions" });
  await menus.last().scrollIntoViewIfNeeded();
  await menus.last().click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await expect(page.getByText("Edit task")).toBeInViewport();
  await page.waitForTimeout(300);
  await expect(page.getByText("Edit task")).toBeInViewport();
  // The keyboard goes on from the form, not from the menu's button.
  await expect(menus.last()).not.toBeFocused();
  await page.getByRole("button", { name: "Cancel" }).click();

  for (const n of [1, 2, 3, 4]) {
    const row = page.locator("div").filter({ has: page.getByText(`Far down ${n}`, { exact: true }) }).filter({ has: menus }).last();
    await row.getByRole("button", { name: "Task actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await expect(page.getByText(`Far down ${n}`, { exact: true })).toHaveCount(0);
  }
});

test("light or dark can be chosen in Settings", async ({ page }) => {
  await gotoHydrated(page, "/settings");
  await page.getByRole("link", { name: "Appearance" }).click();
  await page.getByRole("radio", { name: /^Dark/ }).click({ force: true });
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.reload();
  await expect(page.getByRole("radio", { name: /^Dark/ })).toBeChecked();
  await page.getByRole("radio", { name: /^Light/ }).click({ force: true });
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("an approval given in Telegram shows as one line, with the tool's answer folded away", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  // The message the engine writes after Approve, here sent by hand.
  await page.getByPlaceholder("Message Pilot…").fill(approvalPrompt({ approved: true, call: "Docs → search", output: "<b>raw</b> results" }));
  await page.getByPlaceholder("Message Pilot…").press("Enter");
  const note = page.locator("[data-approval]");
  await expect(note.getByText("Approved in Telegram: Docs → search")).toBeVisible();
  await expect(note.getByText("<b>raw</b> results")).toBeHidden();
  await note.getByText("What it answered").click();
  await expect(note.getByText("<b>raw</b> results")).toBeVisible();
  await expect(page.getByRole("log").getByText(/^\[Approval\]/)).toHaveCount(0);
});
