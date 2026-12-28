import { defineConfig, devices } from "@playwright/test";

// End-to-end tests against a throwaway local instance (e2e/serve.mjs): real Workers runtime,
// D1, Durable Objects and UI, with a scripted model. Run with `pnpm test:e2e`.
const WEB = "http://localhost:8798";

export default defineConfig({
  testDir: "e2e",
  // One owner, one shared instance: run in order.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: WEB, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: {
    command: "node e2e/serve.mjs",
    url: `${WEB}/api/health`,
    timeout: 240_000,
    reuseExistingServer: false,
    stdout: "pipe",
  },
  projects: [
    { name: "setup", testMatch: /owner\.setup\.ts/ },
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        storageState: "e2e/.auth/owner.json",
        // A fake microphone, allowed without a prompt, for the chat's mic button.
        permissions: ["microphone"],
        launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
      },
      dependencies: ["setup"],
    },
  ],
});
