import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { gotoHydrated } from "./hydrated";

// Slack and Discord on the Channels page. Connecting needs the real platforms (live test); here
// the cards and their setup steps are checked.
test("Channels lists Slack and Discord with their setup steps", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await gotoHydrated(page, "/settings/channels");

  const slack = page.locator('[data-slot="root"], div').filter({ has: page.getByText("Slack", { exact: true }) }).filter({ has: page.getByRole("button", { name: "Connect" }) }).last();
  await expect(page.getByText("Slack", { exact: true })).toBeVisible();
  await expect(page.getByText("Discord", { exact: true })).toBeVisible();
  // X is hidden for now (HIDDEN_CHANNELS); its neighbours aren't.
  await expect(page.getByText("Messenger", { exact: true })).toBeVisible();
  await expect(page.getByText("X", { exact: true })).toHaveCount(0);

  // Slack: the manifest comes with this app's Events URL already in it.
  await slack.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByText(/Create New App → From a manifest/)).toBeVisible();
  await page.getByRole("button", { name: "Copy app manifest" }).click();
  const manifest = JSON.parse(await page.evaluate(() => navigator.clipboard.readText())) as { settings: { event_subscriptions: { request_url: string; bot_events: string[] } } };
  expect(manifest.settings.event_subscriptions.request_url).toBe(`${new URL(page.url()).origin}/messengers/slack/webhook`);
  expect(manifest.settings.event_subscriptions.bot_events).toContain("message.im");
  await expect(page.getByLabel("Bot User OAuth Token")).toBeVisible();
  await expect(page.getByLabel("Signing secret")).toBeVisible();

  // Discord: only the bot token is asked for.
  const discord = page.locator("div").filter({ has: page.getByText("Discord", { exact: true }) }).filter({ has: page.getByRole("button", { name: "Connect" }) }).last();
  await discord.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByText(/press New Application/)).toBeVisible();
  await expect(page.getByLabel("Bot token")).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Discord" })).toBeVisible();
});

// The app can be installed and the App page offers notifications. A real push needs a real
// browser push service (live test); here the manifest, the service worker and the page are checked.
test("NuxPilot is installable and Settings → App offers notifications", async ({ page, request }) => {
  const manifest = (await (await request.get("/manifest.webmanifest")).json()) as { name: string; display: string; icons: { src: string }[] };
  expect(manifest.name).toBe("NuxPilot");
  expect(manifest.display).toBe("standalone");
  for (const icon of manifest.icons) expect((await request.get(icon.src)).ok()).toBe(true);

  await gotoHydrated(page, "/settings/app");
  await expect(page.getByText("Install NuxPilot", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Notifications on this device")).toBeVisible();
  await expect(page.getByText("Off for this device")).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send a test" })).toBeDisabled();
  expect(await page.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration()))).toBe(true);
});

// Other apps: a key from Settings → API & MCP works for the OpenAI-compatible API and the MCP
// server, and stops working when removed. Then an app signs in with NuxPilot (OAuth + PKCE).
test("API & MCP: keys for the API and MCP, and Sign in with NuxPilot", async ({ page, request, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await gotoHydrated(page, "/settings/api");
  await expect(page.locator("[data-mcp-url]")).toHaveValue(/\/mcp$/);
  await page.getByLabel("Name").fill("E2E app");
  await page.getByRole("button", { name: "Make key" }).click();
  const key = (await page.locator("[data-new-key]").textContent())!.trim();
  expect(key).toMatch(/^nxp_/);
  await expect(page.locator("[data-access-key]").filter({ hasText: "E2E app" })).toBeVisible();

  const bearer = { authorization: `Bearer ${key}` };
  const noKey = await request.get("/v1/models", { headers: { authorization: "" } });
  expect(noKey.status()).toBe(401);
  expect(((await (await request.get("/v1/models", { headers: bearer })).json()) as { data: { id: string }[] }).data[0]!.id).toBe("pilot");

  const chat = await request.post("/v1/chat/completions", { headers: bearer, data: { model: "pilot", messages: [{ role: "user", content: "Hello from a script" }] } });
  expect(chat.ok()).toBe(true);
  const answer = (await chat.json()) as { choices: { message: { content: string } }[]; usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } };
  expect(answer.choices[0]!.message.content).toMatch(/^Fake reply/);
  expect(answer.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });

  const mcp = (body: unknown, headers: Record<string, string> = bearer) =>
    request.post("/mcp", { headers: { ...headers, accept: "application/json, text/event-stream" }, data: body });
  const listed = (await (await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as { result: { tools: { name: string }[] } };
  const names = listed.result.tools.map((t) => t.name);
  expect(names).toContain("ask");
  expect(names).toContain("search_chats");
  expect(names).not.toContain("remember"); // the key has no Write
  const noAuth = await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "" });
  expect(noAuth.status()).toBe(401);
  expect(noAuth.headers()["www-authenticate"]).toMatch(/resource_metadata=".+\/\.well-known\/oauth-protected-resource"/);

  // Removed: cut off at once.
  await page.locator("[data-access-key]").filter({ hasText: "E2E app" }).getByRole("button", { name: "Remove" }).click();
  await page.getByRole("button", { name: "Remove key" }).click();
  await expect(page.locator("[data-access-key]").filter({ hasText: "E2E app" })).toHaveCount(0);
  expect((await request.get("/v1/models", { headers: bearer })).status()).toBe(401);

  // Sign in with NuxPilot, as Claude or ChatGPT do it.
  const meta = (await (await request.get("/.well-known/oauth-protected-resource")).json()) as { resource: string; authorization_servers: string[] };
  expect(meta.resource).toMatch(/\/mcp$/);
  const as = (await (await request.get("/.well-known/oauth-authorization-server")).json()) as { registration_endpoint: string; code_challenge_methods_supported: string[] };
  expect(as.code_challenge_methods_supported).toEqual(["S256"]);
  const redirect = "http://localhost:9911/callback";
  const reg = await request.post("/oauth/register", { data: { client_name: "E2E Claude", redirect_uris: [redirect] } });
  expect(reg.status()).toBe(201);
  const clientId = ((await reg.json()) as { client_id: string }).client_id;

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  let returned = "";
  await page.route("http://localhost:9911/**", async (route) => {
    returned = route.request().url();
    await route.fulfill({ body: "back in the app" });
  });
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "xyz", scope: "chat read" });
  // No other site may frame the Allow page (clickjacking).
  expect((await request.get(`/oauth/authorize?${q}`)).headers()["content-security-policy"]).toContain("frame-ancestors 'self'");
  await gotoHydrated(page, `/oauth/authorize?${q}`);
  await expect(page.getByText("E2E Claude wants to connect")).toBeVisible();
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await expect.poll(() => returned).toMatch(/^http:\/\/localhost:9911\/callback\?/);
  const back = new URL(returned);
  expect(back.searchParams.get("state")).toBe("xyz");
  const token = await request.post("/oauth/token", {
    form: { grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: redirect, client_id: clientId, code_verifier: verifier },
  });
  expect(token.ok()).toBe(true);
  const { access_token, scope } = (await token.json()) as { access_token: string; scope: string };
  expect(scope).toBe("chat read");
  const init = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } } }, { authorization: `Bearer ${access_token}` });
  expect(((await init.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name).toBe("nuxpilot");
  await gotoHydrated(page, "/settings/api");
  await expect(page.locator("[data-access-key]").filter({ hasText: "E2E Claude" })).toContainText("signed in");
});

// Moving from Hermes: pick the folder, see a preview, import what's ticked. Secrets in the folder
// are never read or sent.
test("Backup: import from a Hermes folder, without sending its secrets", async ({ page }) => {
  const root = join(mkdtempSync(join(tmpdir(), "nxp-hermes-")), ".hermes");
  const put = (rel: string, text: string) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(".env", "OPENAI_API_KEY=sk-e2e-secret");
  put("auth.json", '{"token":"tok-e2e-secret"}');
  put("memories/USER.md", "Owns a bike called Blue\n§\nWorks from home on Fridays");
  put("memories/MEMORY.md", "The printer needs the blue cable");
  put("SOUL.md", "You are a cheerful helper.");
  put("skills/home/plant-care/SKILL.md", "---\nname: plant-care\ndescription: Reminds the owner how to look after their plants.\n---\n\nWater weekly.");
  put("cron/jobs.json", JSON.stringify([{ name: "Plant check", prompt: "Check on the plants", schedule: { kind: "cron", expr: "0 10 * * 6" } }]));

  await gotoHydrated(page, "/settings/backup");
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/import") && r.method() === "POST") sent.push(r.postData() ?? "");
  });
  await page.locator("[data-foreign-folder]").setInputFiles(root);
  const preview = page.locator("[data-foreign-preview]");
  await expect(preview).toContainText("Found in your Hermes folder");
  await expect(preview).toContainText("Owns a bike called Blue");
  await expect(preview).toContainText("plant-care");
  await expect(preview).toContainText("every week on Saturday at 10:00");
  await preview.getByRole("button", { name: "Import" }).click();
  const report = page.locator("[data-foreign-report]");
  await expect(report).toContainText("From Hermes: 2 facts, 1 note, 1 skill and 1 task added");
  await expect(report).toContainText("paused");
  expect(sent.length).toBe(2);
  for (const body of sent) {
    expect(body).not.toContain("e2e-secret");
    expect(body).toContain("memories/USER.md");
  }

  await gotoHydrated(page, "/tasks");
  await expect(page.getByText("Plant check")).toBeVisible();
});

// The browser can be limited to chosen sites (enforced by Cloudflare's Browser Run guardrails).
test("Browser: limit it to chosen sites", async ({ page }) => {
  await gotoHydrated(page, "/settings/browser");
  const card = page.locator("[data-browser-sites]");
  await card.getByText("Only these sites", { exact: true }).click();
  await card.getByRole("textbox").fill("https://www.bbc.co.uk/news\ngithub.com");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("The browser may open 2 sites").first()).toBeVisible();
  await gotoHydrated(page, "/settings/browser");
  await expect(page.locator("[data-browser-sites]").getByRole("textbox")).toHaveValue("bbc.co.uk\ngithub.com");

  // Nonsense is refused with a reason; back to any site.
  await page.locator("[data-browser-sites]").getByRole("textbox").fill("not a site");
  await page.locator("[data-browser-sites]").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Not a website: not/).first()).toBeVisible();
  await page.locator("[data-browser-sites]").getByText("Any site", { exact: true }).click();
  await page.locator("[data-browser-sites]").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("The browser may open any site").first()).toBeVisible();
});
