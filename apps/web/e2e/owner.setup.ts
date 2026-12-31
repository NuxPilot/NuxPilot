import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test as setup } from "@playwright/test";
import { OWNER_FILE } from "./owner";
import { AUTH_DIR, WEB } from "./slot.mjs";
import { holdScripts } from "./slow-start";

// A fresh instance sends everyone to /setup; the first account becomes the owner.
setup("create the owner through /setup", async ({ page, request }) => {
  const email = `owner-${Date.now()}@e2e.test`;
  const password = `e2e-${randomUUID()}-Pass!`;

  // Typed before the page has finished loading: nothing may be lost.
  const release = await holdScripts(page);
  await page.goto("/", { waitUntil: "commit" });
  await expect(page).toHaveURL(/\/setup/);
  await page.getByLabel("Your name").fill("E2E Owner");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  release();
  await page.getByRole("button", { name: "Create owner account" }).click();
  // A new owner lands on Settings → Getting started with a welcome note and the checklist.
  await expect(page.getByText("Your owner account is ready")).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/start/);
  await expect(page.locator("[data-item=passkey][data-done=false]")).toBeVisible();

  const me = await (await page.request.get("/api/me")).json();
  expect(me.user?.email).toBe(email);

  // Sign-ups close once there is an owner.
  const second = await request.post("/api/auth/sign-up/email", {
    headers: { origin: WEB },
    data: { name: "Intruder", email: "intruder@e2e.test", password: "intruder-password-1" },
  });
  expect(second.status()).toBe(403);

  mkdirSync(AUTH_DIR, { recursive: true });
  writeFileSync(OWNER_FILE, JSON.stringify({ email, password, userId: me.user.id }));
  await page.context().storageState({ path: `${AUTH_DIR}/owner.json` });
});
