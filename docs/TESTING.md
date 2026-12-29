# Testing

| Layer | Tool | Where | Run | In CI |
|---|---|---|---|---|
| Lint | ESLint (`eslint.config.mjs`; likely mistakes only, no formatting rules) | everything | `pnpm lint` at the root | yes |
| Unit | Vitest (Node) | `workers/engine/test/*.test.ts`, `apps/web/test/`, `packages/crypto` | `npx vitest run` in that folder, or `pnpm test` at the root for all | yes |
| Integration | Vitest + `@cloudflare/vitest-plugin` (the real engine Worker in workerd: D1, Durable Objects, Dynamic Workers, Workflows) | `workers/engine/test/integration/` | same command | yes |
| End to end | Playwright (Chromium) against a throwaway local instance with a scripted model | `apps/web/e2e/` | `pnpm test:e2e` in `apps/web` | yes (`e2e` job) |
| Real model | Node scripts against your own instance | `apps/web/scripts/smoke-chat.mjs`, `redteam.mjs` | by hand, before a release or after prompt or model changes | no (they cost money and vary run to run) |

Typecheck: `pnpm -s typecheck` at the root, after `pnpm --filter @nuxpilot/engine build:types`.

## Integration tests

The test files share one loaded engine per Vitest worker (`isolate: false`), because loading it takes far longer than a file's tests. `test/integration/setup.ts` empties the storage before each file. What does carry over is module-level state in `src/`, and anything a test changes on `env` or a global by hand: put it back afterwards (`vi.spyOn` and `vi.stubGlobal` are undone for you).

To check that files don't depend on each other's order: `npx vitest run --project workers --sequence.shuffle.files`.

## Self-hosted version

- `pnpm test:e2e:selfhost` in `apps/web` runs the same browser tests against `selfhost/server.mjs` instead of `wrangler dev`.
- `.github/workflows/docker.yml` builds the image, signs up, restarts it and checks that the data is still there. It runs when files that affect the image change, or by hand.
- `selfhost/gate.test.mjs` covers what the gate in front of the runtime refuses.

## End-to-end tests

`pnpm test:e2e` builds the web app, then Playwright starts `e2e/serve.mjs`. That script runs a separate instance so it needs no Cloudflare login and doesn't touch your dev data:

- **State:** `.wrangler/e2e/` (D1, Durable Objects, logs), wiped on every run. It has its own wrangler config folder, so it has its own dev registry, apart from your `pnpm dev` servers.
- **Ports:** engine 8797, web 8798 (inspectors 9337 and 9338). It can run while the normal dev servers on 8787 and 8788 are up.
- **The engine** runs from a generated `workers/engine/wrangler.e2e.json` (gitignored), which is `wrangler.jsonc` without `ai` and `browser` (both need Cloudflare's remote services) and `otlp`. Without them, `web_fetch` and the browser tool aren't offered, so they aren't tested.
- **The model** is `src/models/fake.ts`, switched on with `--var FAKE_MODEL:1`. It is never set in a `wrangler.jsonc`, and a unit test fails if it is.
  - It answers `Fake reply: <the owner's first line>`.
  - An owner message can script tool calls: `[tool:read {"path":"/workspace/a.md"}] [tool:set_context {"label":"memory","content":"x","action":"append"}]` calls them in order. It then answers `Fake reply: done (<each tool: its result>)`, so a test can see what ran and what was blocked.
  - Chat titles come back as "Fake chat title".
  - `[slow]` streams the answer slowly, and `[lines:N]` answers with N lines after as much thinking.
  - Structured answers (research) get a sample that fits the schema. `[plain answer]` makes the model answer in plain text first; `[always plain answer]` every time.
- **Secrets** (credentials key, auth secret) are random per run.
- **The owner** is created by the `setup` project through the real `/setup` page. Its session is saved to `e2e/.auth/` (gitignored) for the other tests.
- **Faster:** after a build, run parts side by side, each with its own `E2E_SLOT` (its own ports and data), for example `E2E_SLOT=1 npx playwright test --shard=1/4`, `E2E_SLOT=2 … --shard=2/4` and so on. Four at once is enough: more makes slow pages time out. For the self-hosted server: `E2E_SLOT=1 node e2e/selfhost.mjs --shard=1/4`.
- If it fails, look at `apps/web/test-results/` (screenshots, traces: `npx playwright show-trace …`) and `.wrangler/e2e/logs/engine.log` and `web.log`. In CI the tests run in two halves (`--shard`), and these are uploaded as `e2e-report-1` and `e2e-report-2`.

What it covers now:
- setup and closed sign-ups
- sign-in redirects, and 401 and 403 on owner routes and other users' hubs
- the main chat streaming and surviving a reload
- Stop, long chats, the spending cap, research that answers in the wrong form, and backup (`reliability.spec.ts`)
- a new chat answering and being titled
- custom instructions saving
- the taint gate end to end: a memory write after reading a file is blocked and shown as blocked, and works in a clean turn

Writing tests:
- Pages are server-rendered. Before typing into a page that loads data, open it with `gotoHydrated(page, url)` (`e2e/hydrated.ts`), or Nuxt's hydration replaces what was typed.
- Look for chat text inside `page.getByRole("log")`. The sidebar shows each chat's last message too.
- Before sending a second message, wait for the reply to finish (the Retry button appears).
