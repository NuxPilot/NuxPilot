import { expect, test, type Page } from "@playwright/test";
import type { ChannelsOverview, McpServerView } from "@nuxpilot/engine/web-types";
import { gotoHydrated } from "./hydrated";

test.use({ viewport: { width: 375, height: 812 } });

const LONG_URL = "https://a-rather-long-worker-name.some-account-name.workers.dev/very/long/path/to/an/mcp/server/endpoint";
const now = Date.now();
const channel = (id: string, label: string, account: string): ChannelsOverview["channels"][number] => ({
  id, label, account, configured: true, source: "settings", webhookPath: `/webhooks/${id}/0123456789abcdef0123456789abcdef`, verifyToken: "0123456789abcdef0123456789abcdef",
  health: { problem: `Wrong response from the webhook ${LONG_URL}`, lastErrorAt: now, lastError: `Request to ${LONG_URL} failed` },
});

/** Every channel connected, linked and complaining, with the long values real accounts have. */
const fullChannels = (real: ChannelsOverview): ChannelsOverview => ({
  ...real,
  channels: [
    channel("telegram", "Telegram", "@the_longest_telegram_name_32_bot"),
    channel("slack", "Slack", "A Workspace With A Long Name"),
    channel("discord", "Discord", "assistant#1234"),
    channel("whatsapp", "WhatsApp", "+1 555 123 4567 (Test number)"),
    channel("messenger", "Messenger", "A Facebook Page With A Long Name"),
  ],
  email: { accountAddress: "a.long.account.address@a-long-domain-name.example.com", assistantAddress: "assistant@a-very-long-domain-name.example.com", lastInboundAt: now, lastError: LONG_URL, lastErrorAt: now },
  pending: [{ platform: "telegram", label: "Telegram", display: "Someone With A Long Name", createdAt: now, expiresAt: now + 60_000 }],
});

const servers: McpServerView[] = [
  { id: "a", name: "A connector with a long name", url: LONG_URL, state: "failed", authUrl: null, error: `Could not reach ${LONG_URL}`, policy: "always", tools: [{ name: "a_very_long_tool_name_that_goes_on_and_on_and_on_for_ever", description: "Does things", readOnly: true }] },
  { id: "b", name: "GitHub", url: LONG_URL, state: "authenticating", authUrl: LONG_URL, error: null, policy: "auto", tools: [] },
];

/** The hub answers for real, except these two calls, which get full lists. */
async function fillHub(page: Page) {
  await page.routeWebSocket(/\/agents\/hub\//, (ws) => {
    const server = ws.connectToServer();
    const asked = new Map<string, string>();
    ws.onMessage((m) => {
      const text = String(m);
      if (text.includes('"rpc"')) {
        const r = JSON.parse(text) as { id: string; method: string };
        asked.set(r.id, r.method);
      }
      server.send(m);
    });
    server.onMessage((m) => {
      const text = String(m);
      if (!text.includes('"rpc"')) return ws.send(m);
      const r = JSON.parse(text) as { id: string; result: unknown };
      const method = asked.get(r.id);
      if (method === "channelsOverview") r.result = fullChannels(r.result as ChannelsOverview);
      if (method === "listServers") r.result = servers;
      ws.send(JSON.stringify(r));
    });
  });
}

/** What sticks out of the screen or of its card, unless a box of its own scrolls or clips it. */
const stickingOut = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const panel = document.querySelector<HTMLElement>("[id*=settings]")!;
    for (const el of panel.querySelectorAll<HTMLElement>("*")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || el.closest(".sr-only")) continue;
      let limit = window.innerWidth;
      let boxed = false;
      for (let p = el.parentElement; p && p !== panel; p = p.parentElement) {
        const box = p.getBoundingClientRect();
        // The page's own scroller is no excuse; a table or code box is.
        if (getComputedStyle(p).overflowX !== "visible" && p.parentElement !== panel) boxed = true;
        if (p.dataset.slot === "container") limit = Math.min(limit, box.right);
        if (boxed) break;
      }
      if (!boxed && r.right > limit + 1) out.push(`${el.tagName}.${el.className} ${Math.round(r.right)} > ${Math.round(limit)}: ${el.textContent?.trim().slice(0, 40)}`);
    }
    const body = panel.querySelector<HTMLElement>("[data-slot=body]");
    if (body && body.scrollWidth > body.clientWidth + 1) out.push(`page scrolls sideways: ${body.scrollWidth} > ${body.clientWidth}`);
    return out;
  });

test("every settings page fits a phone screen, with everything connected", async ({ page }) => {
  await fillHub(page);
  const model = "anthropic/claude-a-long-model-name-with-a-date-20261227";
  const usage = await (await page.request.get("/api/usage")).json();
  usage.byModel = [{ provider: "anthropic", model, usd: 12.3456, neurons: 1234567, input: 1e6, output: 1e6, calls: 1234 }];
  usage.recent = [{ ts: new Date().toISOString(), agent: "voice-input", chatId: null, model, input: 1e6, output: 1e6, usd: 12.3456, neurons: 1234567 }];
  await page.route(/\/api\/usage(\?|$)/, (route) => route.fulfill({ json: usage }));

  await gotoHydrated(page, "/settings");
  const picker = page.getByRole("combobox", { name: "Settings section" });
  await picker.click();
  const sections = await page.getByRole("option").allInnerTexts();
  await page.keyboard.press("Escape");
  expect(sections).toHaveLength(15);

  for (const name of [...sections.slice(1), sections[0]!]) {
    await picker.click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(picker).toContainText(name);
    if (name === "Channels") {
      await expect(page.getByText("Voice replies (Telegram)")).toBeVisible();
      await page.getByRole("button", { name: "Replace bot" }).click();
      for (const b of await page.getByRole("button", { name: "Update", exact: true }).all()) await b.click();
      await page.getByRole("button", { name: "Add an address" }).click();
      await page.getByText("Set up an address for").click();
    }
    if (name === "Connectors") await page.getByRole("button", { name: "1 tools" }).click();
    if (name === "Usage") await page.getByRole("button", { name: "Recent model calls" }).click();
    await page.waitForLoadState("networkidle");
    expect.soft(await stickingOut(page), name).toEqual([]);
    await page.screenshot({ path: test.info().outputPath(`${name.replace(/\W+/g, "-")}.png`) });
    if (name === "Channels") {
      for (const [i, t] of ["Messages Pilot starts", "Linked accounts", "Email"].entries()) {
        await page.getByText(t, { exact: true }).first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: test.info().outputPath(`Channels-${i}.png`) });
      }
    }
  }
});

test("on a phone the model jobs are a drop-down with their full names", async ({ page }) => {
  await gotoHydrated(page, "/settings");
  await expect(page.getByRole("tablist")).toBeHidden();
  const job = page.getByRole("combobox", { name: "Model job" });
  await expect(job).toContainText("Chat");
  await job.click();
  await expect(page.getByRole("option")).toHaveText(["Chat", "Chat backup", "Background", "Background backup", "Images"]);
  await page.screenshot({ path: test.info().outputPath("jobs.png") });
  await page.getByRole("option", { name: "Background backup" }).click();
  await expect(page.getByText("Takes over when the background model fails")).toBeVisible();

  // From a tablet up there is room for the tabs, and none is cut off.
  await page.setViewportSize({ width: 768, height: 900 });
  await expect(job).toBeHidden();
  await expect(page.getByRole("tab", { name: "Background backup" })).toHaveAttribute("aria-selected", "true");
  const cut = await page.getByRole("tab").evaluateAll((els) => els.filter((e) => [...e.querySelectorAll("span")].some((s) => s.scrollWidth > s.clientWidth + 1)).length);
  expect(cut).toBe(0);
});
