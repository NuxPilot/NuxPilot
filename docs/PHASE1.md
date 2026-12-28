# Phase 1 — Foundation

Status: **built, tested locally, deployed**. Production is unclaimed: the owner account is created at `/setup` with the setup token.

## What exists

| Piece | Where | Notes |
|---|---|---|
| D1 schema and migrations | `packages/db` | better-auth tables (generated with `pnpm --filter @nuxpilot/db auth:schema`) plus `settings`, `model_profiles`, `credentials`, `budgets`, `usage_ledger`, `audit_log`. Database `nuxpilot-db`, bound as `DB` in both Workers. |
| Secrets envelope | `packages/crypto` | AES-256-GCM, versioned master keys `CREDENTIALS_KEY_V<n>`; the AAD binds each ciphertext to its user and row. Only the engine holds the keys. 7 unit tests. |
| Auth | `apps/web/server/utils/auth.ts` | better-auth per request: email and password (12+ characters), passkeys, API keys (for later CLI and MCP use). Owner mode: the first account becomes the owner, then sign-ups close. Outside localhost, sign-up also needs `SETUP_TOKEN`. |
| Session-pinned chat | `apps/web/server/routes/agents/[...path].ts` | Only `/agents/hub/<own user id>/…` is forwarded; other agent classes and instances get 403. |
| Model profiles | `workers/engine/src/models` | `Hub.beforeTurn` loads the active `chat` profile from D1 (15 s cache, cleared on save) and decrypts any direct key. Supported routes: Workers AI, Gateway catalog, Gateway BYOK alias, and a direct key (Anthropic, OpenAI or Google). With no saved profile, the Workers AI default is used. |
| Engine RPC | `workers/engine/src/rpc/engine-api.ts` | `health`, `saveCredential`, `deleteCredential`, `invalidate`, `testModel`, `diagSkillSandbox`. |
| UI | `apps/web/app` | `/setup`, `/login` (password or passkey), `/` chat, `/settings` (chat model with save and test, passkeys, sandbox self-test). |
| Messenger routing | `workers/engine/src/index.ts` | Webhooks go to the owner's instance; the owner id is read from D1. |
| CI | `.github/workflows/ci.yml` | Typecheck, tests, web build, migration drift check. It is inert until a GitHub remote exists. |

Removed: the Phase 0 placeholder token auth (`/login` POST, `OWNER_TOKEN`) and the `/__spike/*` routes. The sandbox spike survives as the owner-only `/api/diag/skill`.

## Verified

Local runs (both Workers, shared D1):

- **Setup redirects:** a fresh install redirects to `/setup`.
- **Sign-up:**
  - The first sign-up becomes the owner.
  - A second sign-up gets 403.
  - A bad password gets 401.
- **Pinning:** without a cookie the WebSocket is refused, another instance gets 403, and another agent class gets 403.
- **Chat:** streams through the default model (`scripts/smoke-chat.mjs` passes).
- **Model profiles:**
  - An invalid profile gets 400.
  - A direct key is stored encrypted; the ciphertext does not contain the key, and the hint shows the last 4 characters.
  - The test call and live chat both use the saved profile: a fake key gives "invalid x-api-key".
  - Reset deletes the key.
  - Every change writes an audit row.
- **Sandbox self-test:** allowed host 200 with the secret injected, blocked host 403, and the skill cannot see the secret.

Production (unclaimed):

- `/api/me` reports setup needed with a token.
- Sign-up without a token, or with a wrong one, gets 401.
- `/agents`, `/api/settings` and `/api/diag` get 401 when signed out.
- The engine is not publicly reachable (404).
- Health reports `loader`, `ai`, `db` and `credentialsKey` all present.

**Not verified in production:** sign-up, chat and settings after an owner exists, because the owner account is the user's to create. After setup, run `node apps/web/scripts/smoke-chat.mjs https://nuxpilot-web.<your-subdomain>.workers.dev <email> <password>`.

## Running locally

```sh
pnpm install
cp workers/engine/.dev.vars.example workers/engine/.dev.vars   # fill CREDENTIALS_KEY_V1
cp apps/web/.dev.vars.example apps/web/.dev.vars               # fill BETTER_AUTH_SECRET
pnpm db:migrate:local
pnpm dev:engine                                  # :8787
pnpm --filter @nuxpilot/web build && pnpm --filter @nuxpilot/web preview   # :8788
```

Open http://localhost:8788. Setup on localhost needs no token. Both Workers persist to `./.wrangler/state`, so they share one local D1.

## Production secrets (gitignored local copies)

| Worker | Secret | Local copy |
|---|---|---|
| engine | `CREDENTIALS_KEY_V1` | `workers/engine/.credentials-key.local` — **back this up**; losing it makes stored API keys unreadable (re-enter them). |
| engine | `SPIKE_SECRET` | dummy value for the sandbox self-test |
| web | `BETTER_AUTH_SECRET` | `apps/web/.auth-secret.local` — changing it signs everyone out |
| web | `SETUP_TOKEN` | `apps/web/.setup-token.local` — needed once, at `/setup` |

`pnpm run deploy` (the same as `pnpm nuxpilot deploy`) builds the web app, applies D1 migrations remotely, then deploys the engine and then the web Worker.

## Known gaps / notes

- Phase 0 chat history was stored in the instance named `owner`. Chat is now keyed by user id, so that history does not carry over.
- A sign-up race could create a second user. It cannot reach anything: every route checks against the recorded owner id.
- Locally, `wrangler dev` sometimes logs `SQLITE_BUSY` from the trace exporter, because both processes share a persist directory. This is harmless.
- The better-auth rate limiter uses per-isolate memory. Moving it to D1 or KV belongs in Phase 7 hardening.
