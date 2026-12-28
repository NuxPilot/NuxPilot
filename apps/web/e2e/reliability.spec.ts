import { readFileSync, statSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { gotoHydrated } from "./hydrated";

// The five faults found first in testing: Stop, long chats, the spending cap, research and backup.

async function newChat(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  return page.getByPlaceholder("Message Pilot…");
}

const SLOW = "[slow] one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen THE-END";

test("Stop ends the reply on the server, not just on the page", async ({ page }) => {
  const box = await newChat(page);
  await box.fill(SLOW);
  await box.press("Enter");
  const log = page.getByRole("log");
  await expect(log.getByText(/Fake reply: \[slow\] one/)).toBeVisible();
  await page.getByRole("button", { name: /stop/i }).click();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();

  // The whole reply takes about 6 s. Left running, it would be stored by now.
  await page.waitForTimeout(9000);
  await page.reload();
  await expect(log.getByText(/Fake reply: \[slow\] one/)).toBeVisible();
  await expect(log.getByText(/Fake reply:.*THE-END/)).toHaveCount(0);

  // And the chat still works.
  await page.getByPlaceholder("Message Pilot…").fill("still there?");
  await page.getByPlaceholder("Message Pilot…").press("Enter");
  await expect(log.getByText("Fake reply: still there?")).toBeVisible();
});

test("Stop ends a very fast reply at once", async ({ page }) => {
  // When the page asks to stop, and when the last piece of the reply arrives.
  let asked = 0;
  let last = 0;
  page.on("websocket", (ws) => {
    ws.on("framesent", ({ payload }) => {
      if (String(payload).includes("cf_agent_chat_request_cancel")) asked ||= Date.now();
    });
    ws.on("framereceived", ({ payload }) => {
      if (String(payload).includes("text-delta")) last = Date.now();
    });
  });
  const box = await newChat(page);
  await box.fill("[flood:60000]");
  await box.press("Enter");
  await expect.poll(() => last).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: /stop/i }).click();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await page.waitForTimeout(6000);
  expect(last - asked).toBeLessThan(1500);
  await page.reload();
  await expect(page.getByRole("log").getByText(/\[flood:60000\]/)).toBeVisible();
  await expect(page.getByRole("log").getByText("FLOOD-END")).toHaveCount(0);
});

test("a reload in the middle of a reply doesn't stop it", async ({ page }) => {
  const box = await newChat(page);
  await box.fill(SLOW);
  await box.press("Enter");
  const log = page.getByRole("log");
  await expect(log.getByText(/Fake reply: \[slow\] one/)).toBeVisible();
  await page.reload();
  // The question is there straight away, and the reply goes on where it was, with Stop to hand.
  await expect(log.getByText(/^\[slow\] one two/)).toBeVisible({ timeout: 3000 });
  await expect(page.getByRole("button", { name: /stop/i })).toBeVisible({ timeout: 3000 });
  await expect(log.getByText(/Fake reply:.*THE-END/)).toHaveCount(1, { timeout: 20_000 });
});

test("Stop still works after a reload, and leaving the chat doesn't stop its reply", async ({ page }) => {
  const box = await newChat(page);
  const url = page.url();
  await box.fill(SLOW);
  await box.press("Enter");
  const log = page.getByRole("log");
  await expect(log.getByText(/Fake reply: \[slow\] one/)).toBeVisible();
  await page.getByRole("navigation").getByText("Main", { exact: true }).first().click();
  await expect(page).toHaveURL(/main$/);
  await page.waitForTimeout(8000);
  await page.goto(url);
  await expect(log.getByText(/Fake reply:.*THE-END/)).toBeVisible();

  await box.fill(SLOW.replace("one", "uno"));
  await box.press("Enter");
  await expect(log.getByText(/Fake reply: \[slow\] uno/)).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /stop/i }).click();
  await page.waitForTimeout(8000);
  await page.reload();
  await expect(log.getByText(/^\[slow\] uno/)).toBeVisible();
  await expect(log.getByText(/Fake reply: \[slow\] uno.*THE-END/)).toHaveCount(0);
});

test("the page stays usable while a long reply arrives in a long chat", async ({ page }) => {
  test.setTimeout(240_000);
  const box = await newChat(page);
  const done = page.getByRole("button", { name: "Retry" });
  for (let i = 0; i < 4; i++) {
    await box.fill(`[lines:3000] part ${i}`);
    await box.press("Enter");
    await expect(page.getByRole("button", { name: /stop/i })).toBeVisible();
    await expect(done).toBeVisible({ timeout: 90_000 });
  }

  // Longest time the page went without running a timer, while one more long reply streams.
  await page.evaluate(() => {
    const w = window as unknown as { gap: number; last: number };
    w.gap = 0;
    w.last = performance.now();
    setInterval(() => {
      const now = performance.now();
      w.gap = Math.max(w.gap, now - w.last);
      w.last = now;
    }, 20);
  });
  const started = Date.now();
  await box.fill("[lines:3000] the last one");
  await box.press("Enter");
  await expect(page.getByRole("button", { name: /stop/i })).toBeVisible();
  await expect(done).toBeVisible({ timeout: 90_000 });
  const gap = await page.evaluate(() => (window as unknown as { gap: number }).gap);
  console.log(`long chat: reply took ${Date.now() - started} ms, longest pause ${Math.round(gap)} ms`);
  expect(gap).toBeLessThan(1000);
});

test("at the spending cap the chat says why it doesn't answer", async ({ page }) => {
  const save = async (dailyUsd: number | null) =>
    expect((await page.request.put("/api/settings/budget", { data: { dailyUsd, monthlyUsd: null, hardStop: true } })).ok()).toBe(true);
  const box = await newChat(page);
  await save(0);
  try {
    await box.fill("are you there?");
    await box.press("Enter");
    const why = page.getByText(/Your daily budget of .* is used up/);
    await expect(why).toBeInViewport();
    // Sent soon after the chat opened, it used to vanish within 5 s. It also comes back after a reload.
    await page.waitForTimeout(6000);
    await expect(why).toBeInViewport();
    await page.reload();
    await expect(why).toBeInViewport();
    await expect(page.getByRole("link", { name: "Usage settings" })).toHaveAttribute("href", "/settings/usage");
  } finally {
    await save(null);
  }
  await box.fill("and now?");
  await box.press("Enter");
  await expect(page.getByRole("log").getByText("Fake reply: and now?")).toBeVisible();
  await expect(page.getByText(/Your daily budget of/)).toHaveCount(0);
});

async function research(page: Page, question: string) {
  await gotoHydrated(page, "/tasks");
  await page.getByRole("button", { name: "Research" }).click();
  await page.getByLabel("Question").fill(question);
  await page.getByRole("button", { name: "Start research" }).click();
}

test("research finishes when the model answers in plain text first", async ({ page }) => {
  await research(page, "[plain answer] What do hedgehogs eat in winter?");
  await expect(page.getByRole("link", { name: "Open report" }).first()).toBeVisible({ timeout: 50_000 });

  // The report opens as a page to read, not as a download: from here, from Files and from Main.
  const opens = async (link: Locator) => {
    const [report] = await Promise.all([page.waitForEvent("popup"), link.click()]);
    await expect(report.locator("h1").first()).toBeVisible();
    await report.close();
  };
  await opens(page.getByRole("link", { name: "Open report" }).first());
  await page.getByRole("link", { name: "Show in Files" }).first().click();
  await opens(page.getByRole("link", { name: /\.md$/ }).first());
  await gotoHydrated(page, "/chat/main");
  await opens(page.getByRole("log").getByRole("link", { name: "Open report" }).last());
});

test("research that can't finish says so plainly and can be tried again", async ({ page }) => {
  await research(page, "[always plain answer] What do badgers eat in winter?");
  await expect(page.getByText(/didn't give its answer in the form asked for/).last()).toBeVisible({ timeout: 50_000 });
  await expect(page.getByText("think_final_answer")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("Clear chat also removes the last message from the chat list and from search", async ({ page }) => {
  const box = await newChat(page);
  await box.fill("the code is wombat");
  await box.press("Enter");
  const preview = page.getByRole("navigation").getByText("Fake reply: the code is wombat");
  await expect(preview).toBeVisible();
  await page.getByRole("button", { name: "Clear chat" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Clear" }).click();
  await expect(page.getByRole("log").getByText("wombat")).toHaveCount(0);
  await expect(preview).toHaveCount(0);
  await page.reload();
  await expect(page.getByPlaceholder("Message Pilot…")).toBeVisible();
  await expect(page.getByText("the code is wombat")).toHaveCount(0);
});

test("backup exports every chat and imports them again", async ({ page }) => {
  await gotoHydrated(page, "/settings/backup");
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download export" }).click();
  const file = await (await waiting).path();
  await page.locator('input[type="file"]').first().setInputFiles({ name: "export.zip", mimeType: "application/zip", buffer: readFileSync(file) });
  await page.getByRole("dialog").getByRole("button", { name: "Import" }).click();
  await expect(page.getByText(/Added 0 projects, 0 chats \(0 messages\)/)).toBeVisible({ timeout: 30_000 });
});

test("an export larger than one request can hold comes back whole", async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHydrated(page, "/settings/backup");
  const { user } = (await (await page.request.get("/api/me")).json()) as { user: { id: string } };
  const at = (n: number) => `/agents/hub/${user.id}/files?path=/workspace/big/${n}.bin`;
  const origin = new URL(page.url()).origin;
  const size = 20 * 1024 * 1024;
  for (let n = 0; n < 5; n++) expect((await page.request.put(at(n), { data: Buffer.alloc(size, n + 1), headers: { origin } })).ok()).toBe(true);

  const waiting = page.waitForEvent("download", { timeout: 60_000 });
  await page.getByRole("button", { name: "Download export" }).click();
  const file = await (await waiting).path();
  expect(statSync(file).size).toBeGreaterThan(5 * size);

  expect((await page.request.delete(at(3), { headers: { origin } })).ok()).toBe(true);
  await page.locator('input[type="file"]').first().setInputFiles(file);
  await page.getByRole("dialog").getByRole("button", { name: "Import" }).click();
  await expect(page.getByText(/Added 0 projects, 0 chats \(0 messages\), 1 files/)).toBeVisible({ timeout: 90_000 });
  const back = await (await page.request.get(at(3))).body();
  expect([back.byteLength, back[0], back.at(-1)]).toEqual([size, 4, 4]);

  await page.request.delete(`/agents/hub/${user.id}/files?path=/workspace/big`, { headers: { origin } });
});
