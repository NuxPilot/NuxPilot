import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";

// What the owner sees in a chat: the reply in view, the message box, loading, and unsent messages.

const CHAT_SOCKET = /\/sub\/chat\//;
const SLOW = "[slow] one two three four five six seven eight nine ten eleven twelve THE-END";

async function newChat(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page).toHaveURL(/\/chat\/(?!main)[\w-]+$/);
  return page.getByPlaceholder("Message Pilot…");
}

/** How far the end of the conversation is below the visible part. */
const below = (page: Page) =>
  page.getByRole("log").evaluate((log) => {
    let box = log.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!;
    return Math.round(box.scrollHeight - box.scrollTop - box.clientHeight);
  });

test("the chat follows a reply to its end, and leaves you alone when you scroll up", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  const box = await newChat(page);
  const retry = page.getByRole("button", { name: "Retry" });
  for (const n of [1, 2, 3]) {
    await box.fill(`[lines:60] question ${n}`);
    await box.press("Enter");
    await expect(page.getByRole("button", { name: /stop/i })).toBeVisible();
    await expect(retry).toBeVisible();
    await expect.poll(() => below(page)).toBeLessThanOrEqual(5);
    await expect(retry).toBeInViewport();
  }

  await box.fill("[lines:2000] a long one");
  await box.press("Enter");
  await expect(page.getByRole("button", { name: /stop/i })).toBeVisible();
  await page.waitForTimeout(500);
  await page.getByRole("log").hover();
  await page.mouse.wheel(0, -600);
  await expect(retry).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(800);
  expect(await below(page)).toBeGreaterThan(300);

  // The button back to the end is above the message box, and works.
  const down = page.getByRole("button", { name: /scroll to bottom/i });
  const [button, composer] = [await down.boundingBox(), await page.locator("#chat-composer").boundingBox()];
  expect(button!.y + button!.height).toBeLessThanOrEqual(composer!.y);
  await down.click();
  await expect.poll(() => below(page)).toBeLessThanOrEqual(5);
});

test("a very long message scrolls inside the message box", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  const box = await newChat(page);
  await box.fill("A long paragraph to paste. ".repeat(210));
  await expect(page.getByRole("button", { name: "Attach files" })).toBeInViewport({ ratio: 1 });
  expect((await box.boundingBox())!.height).toBeLessThan(260);
  await page.setViewportSize({ width: 390, height: 660 });
  await expect(page.getByRole("button", { name: "Attach files" })).toBeInViewport({ ratio: 1 });
});

test("a chat that is slow to load says so, and doesn't look empty", async ({ page }) => {
  const box = await newChat(page);
  await box.fill("remember the heron");
  await box.press("Enter");
  await expect(page.getByRole("log").getByText("Fake reply: remember the heron")).toBeVisible();

  // The history comes neither over the socket nor from the server for a while.
  await page.routeWebSocket(CHAT_SOCKET, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => {
      if (!String(m).includes("cf_agent_chat_messages")) ws.send(m);
    });
  });
  await page.route("**/get-messages", async (route) => {
    await new Promise((r) => setTimeout(r, 3000));
    await route.continue();
  });
  await page.reload();
  await expect(page.getByText("Loading the conversation…")).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(page.getByText("How can I help?")).toHaveCount(0);
  await expect(page.getByRole("log").getByText("Fake reply: remember the heron")).toBeVisible();
});

test("a message sent before the chat has connected still arrives after leaving", async ({ page }) => {
  // Chat sockets reach the server only after 3 seconds.
  let hold = true;
  await page.routeWebSocket(CHAT_SOCKET, async (ws: WebSocketRoute) => {
    if (hold) await new Promise((r) => setTimeout(r, 3000));
    ws.connectToServer();
  });
  const box = await newChat(page);
  const url = page.url();
  await box.fill("sent early");
  await box.press("Enter");
  await page.getByRole("navigation").getByRole("link", { name: "Tasks" }).click();
  await expect(page).toHaveURL(/tasks/);
  await page.waitForTimeout(6000);
  hold = false;
  await page.goto(url);
  await expect(page.getByRole("log").getByText("Fake reply: sent early")).toBeVisible();
});

test("a queued message survives a look at another page, and is sent on return", async ({ page }) => {
  const box = await newChat(page);
  const url = new URL(page.url()).pathname;
  await box.fill(SLOW);
  await box.press("Enter");
  await expect(page.getByRole("log").getByText(/Fake reply: \[slow\] one/)).toBeVisible();
  await box.fill("typed too soon");
  await box.press("Enter");
  // Closing the page now would lose it, so the browser asks.
  const asked = await page.evaluate(() => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(asked).toBe(true);
  await page.getByRole("navigation").getByRole("link", { name: "Tasks" }).click();
  await expect(page.getByText("1 message not sent yet").first()).toBeVisible();
  await page.locator(`a[href="${url}"]`).first().click();
  const log = page.getByRole("log");
  await expect(log.getByText("Fake reply: typed too soon")).toBeVisible({ timeout: 25_000 });
  await expect(log.getByText(/Fake reply: \[slow\].*THE-END/)).toHaveCount(1);
});

test("a message sent while the chat is still connecting keeps its place, and the next one waits", async ({ page }) => {
  // The server's first answers (no reply is running, then an empty transcript) arrive just after
  // the message is sent (or 1 s after connecting), and the reply starts 2 s later.
  let asked = () => {};
  const asking = new Promise<void>((r) => (asked = r));
  await page.routeWebSocket(/\/sub\/chat\/(?!main)/, (ws) => {
    const server = ws.connectToServer();
    const early: (string | Buffer)[] = [];
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      early.sort((a) => (String(a).includes("cf_agent_stream_resume_none") ? -1 : 1));
      for (const m of early) ws.send(m);
    };
    server.onMessage((m) => {
      if (released) setTimeout(() => ws.send(m), 2000);
      else if (/cf_agent_stream_resume_none|cf_agent_chat_messages/.test(String(m))) early.push(m);
      else ws.send(m);
    });
    ws.onMessage((m) => {
      server.send(m);
      if (String(m).includes("cf_agent_stream_resume_request")) {
        asked();
        setTimeout(release, 1000);
      }
      if (String(m).includes("cf_agent_use_chat_request")) release();
    });
  });
  const box = await newChat(page);
  await asking;
  await box.fill("[slow] first question");
  await box.press("Enter");
  await expect(page.getByRole("button", { name: /stop/i })).toBeVisible();
  await page.waitForTimeout(500);
  await box.fill("second question");
  await box.press("Enter");
  await expect(page.getByText("Queued messages")).toBeVisible();
  const log = page.getByRole("log");
  await expect(log.getByText("Fake reply: second question")).toBeVisible({ timeout: 20_000 });
  await expect(log.locator("[data-role=user]")).toHaveCount(2);
});
