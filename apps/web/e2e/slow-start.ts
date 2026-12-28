import type { Page } from "@playwright/test";

/** A slow connection: the page shows, but its scripts wait until the returned function is called. */
export async function holdScripts(page: Page): Promise<() => void> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/_nuxt/**/*.js", async (route) => {
    await released;
    await route.continue();
  });
  return release;
}
