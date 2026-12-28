import type { Page } from "@playwright/test";

/**
 * Open a page and wait until Nuxt has hydrated it. Pages are server-rendered, so inputs show up
 * before Vue owns them; text typed before hydration is replaced when it finishes.
 */
export async function gotoHydrated(page: Page, url: string) {
  await page.goto(url);
  await page.waitForFunction(() => {
    const app = (document.querySelector("#__nuxt") as unknown as { __vue_app__?: { $nuxt?: { isHydrating?: boolean } } } | null)?.__vue_app__;
    return Boolean(app?.$nuxt && !app.$nuxt.isHydrating);
  });
}
