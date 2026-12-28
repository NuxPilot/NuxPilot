# Phase 0 — Spike results

Started 2026-12-23. Versions under test: `nuxt` 4.7.1 (compat 5) · `nitro` 3.0.261221-rc · Vite 8.4 · `@cloudflare/think` 0.26.1 · `agents` 0.38.1 · `ai` 7.1.18 · `@ai-sdk/vue` 4.0.208 · `@cloudflare/computer` 0.10.0 · `wrangler` 4.177 · TypeScript 5.9.3 · Node 24.14.

## Status

| # | Spike | Local | Deployed | Notes |
|---|---|---|---|---|
| S1 | Nuxt 4.7 + compat 5 + Nitro v3 on Workers, typed RPC to engine | ✅ | ✅ 2026-12-23 | Builds for `cloudflare-module`; `/api/health` → `EngineApi.health()` over service binding works |
| S2 | WebSocket proxy Nuxt → `ENGINE_HTTP.fetch()` → Think | ✅ | ✅ (Node client using the browser libraries) | Unauthenticated WS rejected; authenticated WS streams (`scripts/spike-ws.mjs`) |
| S3 | Vue chat client | ✅ basic | ⏳ owner to try in a browser via `/login` | `usePilotChat` = `AgentClient` + `WebSocketChatTransport` + `@ai-sdk/vue` `useChat`. History on connect, live streaming, survives reload. Still to port: resume mid-stream, tool approvals, queued msgs, recovery state |
| S4 | Model routes | ✅ Workers AI | — | `gateway_catalog`, `gateway_byok`, `direct_byok` wired but **need your keys** to test |
| S5 | Telegram via forwarded webhook | ⏳ code ready | ⏳ | Needs a bot token from @BotFather + a public URL (deploy or tunnel) |
| S6 | Dynamic Worker skill + egress gateway | ✅ | ✅ same results on real Workers isolation | Allowed host 200 with secret injected; other host 403; skill cannot see secret. Must re-verify on Cloudflare (local dev doesn't enforce full isolation) |
| S7 | Email in/out | ⏳ | ⏳ | Needs a domain onboarded to Cloudflare Email Service |

## What we learned (design adjustments, folded into PLAN.md)

1. **Messenger routing.** Think matches messenger webhooks inside the *agent's* `onRequest` by path. The engine `fetch` therefore forwards `/messengers/*` to a chosen instance (`getAgentByName(env.Hub, OWNER_ID)`). Single-owner today; multi-user later routes by linked identity via the `conversation` resolver.
2. **Pairing is possible without forking Think.** The `conversation` resolver can return `{ target: "subagent", agentClass: PairingGate }` for unknown senders. `PairingGate` implements `chat()` and replies without calling a model.
3. **Email is first-party** in `agents` (`routeAgentEmail`, `onEmail`, `sendEmail`, secure-reply resolver). No custom channel plumbing needed beyond identity checks.
4. **Vue client is buildable from framework-neutral exports** (`agents/client`, `agents/chat/transport`). The React hook is ~1.7k lines; we port the remaining behaviours in Phase 2.
5. **Per-turn model override** exists (`beforeTurn` → `{ model }`), plus `beforeToolCall` for tool policy/approvals. Budgets and channel policies hook in there.
6. **`createAI` string ids:** use `ai.languageModel(id)` for config-driven ids (the call signature only accepts known/catalog literal types).
7. **Type isolation between Workers:** the web app imports the engine's *emitted declarations* (`@nuxpilot/engine/types`), never its source. `wrangler types` for web runs on its own config only.
8. **Pins:** `@cloudflare/computer` must be `^0.10` (Think's peer range; npm `latest` is 0.11). TypeScript 7 breaks `vue-tsc` → stay on 5.9 for now.
9. **Nitro v3 Cloudflare preset** merges `apps/web/wrangler.jsonc` into `.output/server/wrangler.json` and writes `.wrangler/deploy/config.json`, so `wrangler dev/deploy` in `apps/web` use the build output automatically. Nitro v3 can also re-export extra classes from a `serverEntry` (we don't need it, but it removes the old "can't export DOs" concern).

## How to run locally

```sh
pnpm install
cp workers/engine/.dev.vars.example workers/engine/.dev.vars   # fill in as needed
pnpm --filter @nuxpilot/engine build:types
# terminal 1
cd workers/engine && npx wrangler dev --port 8787
# terminal 2
cd apps/web && npx nuxt build && npx wrangler dev --port 8788 --var OWNER_TOKEN:localtest
# browser: http://127.0.0.1:8788  (set cookie owner_token=localtest)
# or: node apps/web/scripts/spike-ws.mjs 127.0.0.1:8788 localtest
```

Dev-only engine routes (when `SPIKE_ROUTES=1`): `/__spike/ask?q=...` (S4), `/__spike/skill` (S6).

## Placeholder auth (Phase 0 only)

`apps/web/server/utils/session.ts` requires an `OWNER_TOKEN` (cookie `owner_token`, header `x-owner-token` or `?token=`) in any non-dev build, and refuses to serve chat at all if it isn't set. better-auth replaces this in Phase 1.

## Deployment (2026-12-23)

- `nuxpilot-engine`: no public route (`workers_dev: false`, verified 404). Bundle 8.1 MB / 1.6 MB gzip, startup 287 ms — watch both as tools are added (limits: 10 MB gzip, 1 s startup).
- `nuxpilot-web`: https://nuxpilot-web.<your-subdomain>.workers.dev — `/login` exchanges the owner token (stored locally in `apps/web/.owner-token.local`, gitignored) for an HttpOnly cookie. `/api/health` is public and only reports liveness.
- Secrets set: engine `SPIKE_SECRET` (throwaway), web `OWNER_TOKEN`.

## Remaining to close Phase 0

- S4 with your BYOK key(s) and an AI Gateway.
- S5 with a Telegram bot.
- S7 once a domain is onboarded to Email Service.
- Nuxt **dev** mode (`nuxt dev`) with live engine bindings: not yet tried. The build + `wrangler dev` loop works today.
