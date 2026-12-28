import { expect, test } from "@playwright/test";
import { gotoHydrated } from "./hydrated";
import { owner } from "./owner";

// Sub-agents: the scripted model hands two tasks to helpers, each helper answers with its own
// (scripted) model, and both answers come back to the chat.
test("delegate runs each task in a helper and brings the answers back", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  const box = page.getByPlaceholder("Message Pilot…");
  await box.fill(
    '[tool:delegate {"task":"Count the apples in the basket","label":"Apples"}] [tool:delegate {"task":"Count the pears in the basket","label":"Pears"}]',
  );
  await box.press("Enter");
  const log = page.getByRole("log");
  await expect(log.getByText(/delegate: Fake reply: Count the apples in the basket; delegate: Fake reply: Count the pears/)).toBeVisible({ timeout: 30_000 });
  await expect(log.getByText("Helper: Apples")).toBeVisible();
  await expect(log.getByText("Helper: Pears")).toBeVisible();
});

// Image generation: the picture is shown in the chat (the e2e engine makes a 1×1 PNG).
test("generate_image shows the picture in the chat with a download link", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  const box = page.getByPlaceholder("Message Pilot…");
  await box.fill('[tool:generate_image {"prompt":"A red fox in snow","name":"fox"}]');
  await box.press("Enter");
  const log = page.getByRole("log");
  await expect(log.getByText("Made a picture")).toBeVisible({ timeout: 30_000 });
  const img = log.locator("[data-made-image] img");
  await expect(img).toHaveAttribute("alt", "Picture: A red fox in snow");
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(1);
  await expect(log.getByRole("link", { name: "Download" })).toHaveAttribute("download", /^fox-[a-z0-9]+\.png$/);
});

async function newChat(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  return page.getByPlaceholder("Message Pilot…");
}

test("edit and resend answers the edited message instead", async ({ page }) => {
  const box = await newChat(page);
  await box.fill("Plan a trip to Rome");
  await box.press("Enter");
  const log = page.getByRole("log");
  await expect(log.getByText("Fake reply: Plan a trip to Rome")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();

  await page.getByRole("button", { name: "Edit and resend" }).click();
  const editor = page.getByRole("textbox", { name: "Edit your message" });
  await editor.fill("Plan a trip to Lisbon");
  await editor.press("Enter");
  await expect(log.getByText("Fake reply: Plan a trip to Lisbon")).toBeVisible();
  await expect(log.getByText("Fake reply: Plan a trip to Rome")).toHaveCount(0);

  // The server holds the edit too.
  await page.reload();
  await expect(page.getByRole("log").getByText("Fake reply: Plan a trip to Lisbon")).toBeVisible();
  await expect(page.getByRole("log").getByText("Plan a trip to Rome")).toHaveCount(0);
});

test("a message typed during a reply is queued and sent after it; Send now stops the reply", async ({ page }) => {
  const box = await newChat(page);
  await box.fill("[slow] first question");
  await box.press("Enter");
  await expect(page.getByRole("button", { name: /stop/i })).toBeVisible();
  await box.fill("second question");
  await box.press("Enter");
  await expect(page.getByText("Queued messages")).toBeVisible();
  const log = page.getByRole("log");
  await expect(log.getByText("Fake reply: second question")).toBeVisible({ timeout: 20_000 });
  await expect(log.getByText("Fake reply: [slow] first question")).toBeVisible();
  await expect(page.getByText("Queued messages")).toHaveCount(0);

  // Steer: queue one during a slow reply, then send it now. The last reply must have ended first
  // (Retry shows), or this message is queued behind it as well.
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await box.fill("[slow] third question");
  await box.press("Enter");
  await expect(page.getByRole("button", { name: /stop/i })).toBeVisible();
  await box.fill("change of plan");
  await box.press("Enter");
  await page.getByRole("button", { name: "Send now" }).click();
  await expect(log.getByText("Fake reply: change of plan")).toBeVisible({ timeout: 20_000 });
  await expect(log.getByText("Fake reply: [slow] third question")).toHaveCount(0);
});

test("typing / opens the skills menu; Escape closes it", async ({ page }) => {
  const box = await newChat(page);
  await box.fill("/");
  const menu = page.locator("[data-slash-menu]");
  await expect(menu).toBeVisible();
  await expect(menu).toContainText(/No skills yet|\/[a-z]/);
  await box.press("Escape");
  await expect(menu).toHaveCount(0);
  await box.fill("/x");
  await expect(menu).toBeVisible();
});

test("the mic records and puts the words in the box", async ({ page }) => {
  const box = await newChat(page);
  await box.fill("Note:");
  await page.getByRole("button", { name: "Speak your message" }).click();
  const stop = page.getByRole("button", { name: /Stop recording/ });
  await expect(stop).toBeVisible();
  await page.waitForTimeout(1200);
  await stop.click();
  await expect(box).toHaveValue("Note: Fake transcript");
});

// Learn a skill: from a workspace file (the e2e engine drafts it without a model). It waits on
// the Skills page for approval.
test("learn_skill turns a file into a skill that waits for approval", async ({ page }) => {
  const { userId } = owner();
  const put = await page.request.put(`/agents/hub/${userId}/files?path=${encodeURIComponent("/workspace/e2e/plants.md")}`, {
    data: "# Watering Plants\n\nWater ferns twice a week and cacti once a month. Check the soil with a finger first.\n",
  });
  expect(put.ok()).toBe(true);
  const box = await newChat(page);
  await box.fill('[tool:learn_skill {"source":"/workspace/e2e/plants.md"}]');
  await box.press("Enter");
  const log = page.getByRole("log");
  await expect(log.getByText(/learn_skill: Wrote a skill from \/workspace\/e2e\/plants\.md: "watering-plants" version 1, waiting/)).toBeVisible({ timeout: 30_000 });
  await expect(log.getByText("Learned a skill from /workspace/e2e/plants.md")).toBeVisible();

  await page.goto("/skills");
  await expect(page.getByText("watering-plants", { exact: true })).toBeVisible();
  await expect(page.getByText("waiting for review").first()).toBeVisible();
});

// Tool rules: "Ask me first" shows the approval card; "Off" leaves the tool out.
test("tool rules: ask first waits for Approve, off leaves the tool out", async ({ page }) => {
  await gotoHydrated(page, "/settings/tools");
  const row = page.locator('[data-tool="generate_image"]');
  await row.getByRole("combobox", { name: "Rule for Make pictures" }).click();
  await page.getByRole("option", { name: "Ask me first" }).click();
  await expect(page.getByText("Make pictures: set to ask you first").first()).toBeVisible();
  expect((await (await page.request.get("/api/settings/tools")).json()).rules).toEqual({ generate_image: "ask" });

  try {
    let box = await newChat(page);
    await box.fill('[tool:generate_image {"prompt":"A blue whale","name":"whale"}]');
    await box.press("Enter");
    const log = page.getByRole("log");
    await expect(log.getByText("Pilot wants to run this")).toBeVisible({ timeout: 30_000 });
    await expect(log.getByText("Made a picture")).toBeVisible();
    await expect(log.locator("[data-made-image]")).toHaveCount(0);
    await log.getByRole("button", { name: "Approve" }).click();
    await expect(log.locator("[data-made-image] img")).toBeVisible({ timeout: 30_000 });

    // Deny is an answer: the same thing asked again gets no second card.
    box = await newChat(page);
    await box.fill('[tool:generate_image {"prompt":"A red kite","name":"kite"}] [tool:generate_image {"prompt":"A red kite"}]');
    await box.press("Enter");
    await expect(log.getByText("A red kite").first()).toBeVisible({ timeout: 30_000 });
    await log.getByRole("button", { name: "Deny" }).click();
    await expect(log.getByText(/Fake reply: done \(.*pressed Deny.*pressed Deny/s)).toBeVisible({ timeout: 30_000 });
    await expect(log.getByRole("button", { name: "Deny" })).toHaveCount(0);
    await expect(log.locator("[data-made-image]")).toHaveCount(0);

    const off = await page.request.put("/api/settings/tools", { data: { rules: { generate_image: "deny" } } });
    expect(off.ok()).toBe(true);
    box = await newChat(page);
    await box.fill('[tool:generate_image {"prompt":"A green turtle"}]');
    await box.press("Enter");
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("log").locator("[data-made-image]")).toHaveCount(0);
  } finally {
    await page.request.put("/api/settings/tools", { data: { rules: {} } });
  }
});
