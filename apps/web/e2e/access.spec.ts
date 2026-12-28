import { expect, test } from "@playwright/test";
import { owner } from "./owner";
import { holdScripts } from "./slow-start";

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the app sends you to sign in, and owner routes refuse", async ({ page, request }) => {
    await page.goto("/settings");
    await expect(page).toHaveURL(/\/login/);
    const { userId } = owner();
    for (const path of ["/api/settings/memory", "/api/usage", `/agents/hub/${userId}/files?path=/workspace`]) {
      expect((await request.get(path)).status(), path).toBe(401);
    }
  });

  test("signing in before the page has finished loading keeps what was typed", async ({ page }) => {
    const { email, password } = owner();
    const release = await holdScripts(page);
    await page.goto("/login", { waitUntil: "commit" });
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByLabel("Password").press("Enter");
    release();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/chat\//);
  });

  test("the public webhook route forwards webhooks only", async ({ request }) => {
    const file = `?path=${encodeURIComponent("/workspace/planted.txt")}`;
    for (const p of ["/messengers/a/b/files", "/messengers/telegram/webhook/files"]) {
      expect((await request.put(p + file, { data: "x" })).status(), p).toBe(404);
      expect((await request.delete(p + file)).status(), p).toBe(404);
    }
    expect((await request.put("/messengers/telegram/webhook", { data: "x" })).status()).toBe(405);
  });
});

test("the owner can't reach another user's hub or other agent classes", async ({ request }) => {
  expect((await request.get("/agents/hub/someone-else/files?path=/workspace")).status()).toBe(403);
  expect((await request.get(`/agents/chat/${owner().userId}`)).status()).toBe(403);
});

test("an unknown address shows the app's own error page", async ({ page }) => {
  const res = await page.goto("/no-such-page");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.getByRole("button", { name: "Back to chat" }).click();
  await expect(page).toHaveURL(/\/chat\//);
});
