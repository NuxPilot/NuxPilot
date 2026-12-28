import { applyD1Migrations, env, reset } from "cloudflare:test";
import { afterAll, vi } from "vitest";

// Runs before each test file. The files share one loaded engine (isolate: false in
// vitest.config.ts), because loading it takes longer than most files' tests. So start each file
// clean: empty storage (Durable Objects, D1, R2), the app schema, and no fake model left on.
await reset();
delete (env as unknown as Record<string, unknown>).FAKE_MODEL;
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS ?? []);

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
