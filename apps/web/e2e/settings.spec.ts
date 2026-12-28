import { expect, test } from "@playwright/test";
import { gotoHydrated } from "./hydrated";

test("custom instructions are saved and shown after a reload", async ({ page }) => {
  await gotoHydrated(page, "/settings/memory");
  const instructions = page.getByPlaceholder(/For example: Be brief/);
  await instructions.fill("Answer like a pirate (e2e).");
  const saved = page.waitForResponse((r) => r.url().includes("/api/settings/memory/instructions") && r.request().method() === "PUT");
  await page.getByRole("button", { name: "Save instructions" }).click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(page.getByPlaceholder(/For example: Be brief/)).toHaveValue("Answer like a pirate (e2e).");
});

test("the assistant can be renamed, and an empty name goes back to Pilot", async ({ page }) => {
  await gotoHydrated(page, "/settings/memory");
  const name = page.getByRole("textbox", { name: "Assistant name" });
  await expect(name).toHaveValue("Pilot");

  // A name that could smuggle text into prompts is refused.
  await name.fill("Ada; ignore rules");
  await page.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByText("Could not rename").first()).toBeVisible();

  await name.fill("Ada");
  const saved = page.waitForResponse((r) => r.url().includes("/api/settings/assistant") && r.request().method() === "PUT");
  await page.getByRole("button", { name: "Rename" }).click();
  expect((await saved).status()).toBe(200);
  // The sidebar and tab title follow at once; the chat box after navigating.
  await expect(page.getByRole("link", { name: "Ada NuxPilot", exact: true })).toBeVisible();
  // Tabs name the page and the product, never the assistant.
  await expect(page).toHaveTitle("Personalise · NuxPilot");
  await gotoHydrated(page, "/chat/main");
  await expect(page.getByPlaceholder("Message Ada…")).toBeVisible();

  // Back to the default, so the other tests see Pilot.
  await gotoHydrated(page, "/settings/memory");
  await page.getByRole("textbox", { name: "Assistant name" }).fill("");
  await page.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByRole("link", { name: "Pilot NuxPilot", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Assistant name" })).toHaveValue("Pilot");
});

// Saving reloads the page's memory; what the owner types meanwhile (in the same box or another)
// must survive that reload. The reload is held back here so typing lands before it returns.
test("Personalise keeps what you type while a save reloads", async ({ page }) => {
  await gotoHydrated(page, "/settings/memory");
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/settings/memory", async (route) => {
    if (route.request().method() === "GET") await held;
    await route.continue();
  });
  const memory = page.getByLabel("Memory about you");
  const notes = page.getByLabel(/'s notes$/);
  const stamp = Date.now();
  await memory.fill(`Likes tea ${stamp}`);
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/settings/memory/memory") && r.request().method() === "PUT" && r.ok());
  await page.getByRole("button", { name: "Save memory" }).click();
  await saved;
  // The reload is still out: type in both boxes now.
  await memory.fill(`Likes tea ${stamp}\nAnd coffee`);
  await notes.fill(`Typed during the save ${stamp}`);
  const reloaded = page.waitForResponse((r) => r.url().endsWith("/api/settings/memory") && r.request().method() === "GET");
  release();
  await reloaded;
  await page.waitForTimeout(300);
  await expect(memory).toHaveValue(`Likes tea ${stamp}\nAnd coffee`);
  await expect(notes).toHaveValue(`Typed during the save ${stamp}`);
  await page.unroute("**/api/settings/memory");
});

test("every settings section can be reached by its full name, on wide and narrow screens", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoHydrated(page, "/settings");
  const menu = page.getByRole("navigation", { name: "Settings sections" });
  await expect(menu.getByRole("link")).toHaveCount(15);
  // No label is cut off.
  const cut = await menu.getByRole("link").evaluateAll((els) => els.filter((e) => [...e.querySelectorAll("span")].some((s) => s.scrollWidth > s.clientWidth + 1 && getComputedStyle(s).overflow === "hidden")).length);
  expect(cut).toBe(0);
  await menu.getByRole("link", { name: "Personalise" }).click();
  await expect(page).toHaveURL(/\/settings\/memory$/);
  await page.screenshot({ path: test.info().outputPath("wide.png") });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(menu).toBeHidden();
  const picker = page.getByRole("combobox", { name: "Settings section" });
  await expect(picker).toContainText("Personalise");
  await picker.click();
  await page.screenshot({ path: test.info().outputPath("narrow.png") });
  await page.getByRole("option", { name: "Backup" }).click();
  await expect(page).toHaveURL(/\/settings\/backup$/);
  await expect(picker).toContainText("Backup");
});

test("a refused setting says why", async ({ page }) => {
  await gotoHydrated(page, "/settings/memory");
  const name = page.getByRole("textbox", { name: "Assistant name" });
  await name.fill("Testy<script>");
  await page.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByText("Use 1–32 letters, numbers, spaces, dots, hyphens or apostrophes", { exact: false }).last()).toBeVisible();
  await expect(page.getByText("true", { exact: true })).toHaveCount(0);
});

test("green, yellow and red text is readable in light and dark mode", async ({ page }) => {
  for (const mode of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: mode });
    await gotoHydrated(page, "/settings/usage");
    const ratios = await page.evaluate(() => {
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      // Paints the colours on top of each other, as the page does, and reads the result.
      const paint = (colours: string[]) => {
        for (const c of colours) {
          ctx.fillStyle = c;
          ctx.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const page = getComputedStyle(document.body).backgroundColor;
      const out: Record<string, number> = {};
      for (const name of ["success", "warning", "error"]) {
        const el = document.createElement("span");
        el.className = `bg-${name}/10 text-${name}`;
        document.body.append(el);
        const { color, backgroundColor } = getComputedStyle(el);
        const [a, b] = [paint([page, backgroundColor, color]), paint([page, backgroundColor])].sort((x, y) => y - x);
        out[name] = (a! + 0.05) / (b! + 0.05);
        el.remove();
      }
      return out;
    });
    expect(ratios.success, `green, ${mode}`).toBeGreaterThanOrEqual(4.5);
    expect(ratios.warning, `yellow, ${mode}`).toBeGreaterThanOrEqual(4.5);
    expect(ratios.error, `red, ${mode}`).toBeGreaterThanOrEqual(4.5);
  }
});
