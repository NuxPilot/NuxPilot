# NuxPilot — Build Plan

> **Name:** the product is **NuxPilot** (nuxpilot.dev, nuxpilot.com). The assistant is called **Pilot** by default, and each owner can rename it in Settings → Personalise; the name is stored in D1 `settings` as `assistant_name:<userId>` and reaches chats through the `identity` context block (a remind block, so a rename doesn't rewrite the cached prompt). In the code, the owner's agent is the `Hub` Durable Object class.

Status: draft v1.1 · 2026-12-23 (Phase 0 in progress — see docs/PHASE0.md)
Source: review of `NuxPilot Cloudflare Agent Architecture.pdf` (Gemini conversation) plus verification against Cloudflare / Nuxt / Nitro docs as of 2026-12-23.

---

## 0. Decisions (locked)

| Topic | Decision | Why |
|---|---|---|
| Hosting | **Cloudflare only, Workers Paid ($5/mo) required** | Dynamic Workers (Skill Forge), self-hosted Kitesurf, 30s+ CPU and sane DO limits all need Paid. Free plan's 10 ms CPU breaks agent loops. |
| Agent core | **`@cloudflare/think`** on the Agents SDK | Gives memory blocks, compaction, FTS5 search, Agent Skills, sub-agents, scheduled tasks, MCP client, durable chat recovery, messenger channels, ThinkWorkflow, OTLP tracing. Experimental → pinned + wrapped (see §9). |
| Models | Any AI SDK v7 model via `createAI` (`agents/models/ai-sdk`) | Think's `getModel()` returns a string id or a `LanguageModel`. Supports Workers AI, AI Gateway catalog (Unified Billing), **BYOK stored in AI Gateway (`byokAlias`)**, and **BYOK direct** (`createAnthropic({ apiKey })` wrapped with `vendorKey: "request"`). |
| Scope v1 | **General personal assistant with channels from day one**: Web, Telegram, Email, WhatsApp, Facebook Messenger, X | Matches OpenClaw/Hermes expectations. |
| Frontend | **Nuxt 4.7+ with `future.compatibilityVersion: 5` and `nitro` (v3) installed instead of `nitropack`** | Nuxt 5 alpha is out (2026-12-15); Nitro v3 is RC (2026-10-22). Running v3 now makes the Nuxt 5 cutover a version bump. Fallback: `nitropack` v2 if a v3 blocker appears. |
| Auth | **better-auth (D1 + Drizzle)**, shipped in **single-owner mode** (first sign-up becomes owner, sign-ups then closed) with a flag to open multi-user later | You know it; it gives passkeys, API keys, OAuth provider (for exposing Pilot as an MCP server later) and a real user table to hang channel identities on. Owner mode keeps self-hosting simple without painting us into a corner. |
| Runtime | Node 24 LTS, pnpm workspaces, TypeScript strict, ESM only | |

---

## 1. Corrections carried over from the PDF review

Must-fix items from the original design (each is addressed in the phases below):

1. Free-tier fallback removed — Paid plan required.
2. Skill secrets: pass **secret names** to the egress gateway, decrypt per request (never bake values into cached Dynamic Worker props). Add `key_version` for master-key rotation.
3. Approved-skill lookup must use a **current-version pointer**, not "all approved rows".
4. Tool schemas from the stored JSON Schema (`jsonSchema()`), not `z.record`.
5. Reflection marks **only the runs it actually read** as reflected (by id), no blanket UPDATE.
6. Proposal approval is a single **D1 batch** (atomic), with optimistic version check.
7. Model tier/alias is **resolved server-side** from config, never taken from the client body.
8. Memory prune actually prunes (one memory system, see §4).
9. Deep-research results return to the conversation (ThinkWorkflow / `AgentWorkflow` callback).
10. Capture learning signals for **all** tools + user feedback, not just skills.
11. Learned rules carry **provenance** and are injected as a clearly delimited block; untrusted fetched content is tagged as such in context.
12. `pnpm deploy` is a pnpm built-in → use `pnpm run deploy`.
13. WebSocket proxy uses **service-binding `fetch()`**, not RPC.
14. Drop the Nitro v2/v3 env shim; use `import { env } from 'cloudflare:workers'`.

---

## 2. Architecture

```
                 Internet
                    │
        ┌───────────▼────────────┐   (only public Worker)
        │  apps/web  (Nuxt)      │  UI, better-auth, REST for UI,
        │  nuxpilot-web          │  /agents/*  → ENGINE.fetch (after session check)
        │                        │  /messengers/* → ENGINE.fetch (provider-signed)
        └───────────┬────────────┘
                    │ Service binding (fetch + RPC EngineApi)
        ┌───────────▼────────────┐   workers_dev: false, no routes
        │ workers/engine         │
        │  Hub (Think root)    │── sub-agents: Mission, ThreadAgent
        │  EngineApi (RPC)       │
        │  ThinkWorkflows        │  research, reflection (cron), export
        │  SkillHttpGateway      │  egress capability for skills
        │  SkillStorage          │  scoped R2 capability
        │  email() handler       │◄── Cloudflare Email Routing
        └──┬──────┬──────┬───────┘
           │      │      │
          D1     R2   DO SQLite (Think sessions, tool_runs)   + Vectorize / AI Search
                       LOADER (Dynamic Workers)  AI (Workers AI + AI Gateway)
                       Browser Run (Chromium / Kitesurf)  send_email
```

### 2.1 Why two Workers (kept from the PDF, for different reasons)
- Agent code stays framework-free and deploys independently of the UI.
- Engine is **never publicly reachable**: all ingress (browser WS, messenger webhooks) goes through the web Worker; email arrives via Email Routing (no HTTP).
- Nuxt 5 cutover touches only `apps/web`.

### 2.2 Agent topology (Think)
- **`Hub`** — Think root agent, **one instance per user** (`name = userId`). Owns: memory blocks, global learned rules, skills, MCP connections, scheduled tasks, the web channel and messenger channels.
- **Messenger conversations** — owner DMs on any platform route to the **owner's `Hub` instance (`conversation: "self"`-style resolver)** so it is one continuous assistant across Telegram/WhatsApp/etc. (Hermes-style). Group chats route to `ThreadAgent` sub-agents (isolated memory, restricted tools).
- **`Mission`** — Think sub-agent for long-running/recurring objectives (research, monitoring). Spawned via `subAgent()` / `agentTool()`; reports back with `deliverNotice()`.
- **Workflows** — `ThinkWorkflow` (`@cloudflare/think/workflows`) for deep research (`step.prompt()`), nightly reflection (Workflow `schedules` cron), export/backup.

> Spike item S5 confirms exactly how messenger webhooks resolve to a root instance name and whether nested sub-agents (Hub → Mission → …) are allowed.

---

## 3. Repository layout

```
nuxpilot/
├─ apps/
│  └─ web/                      Nuxt 4.7+ (compat 5, nitro v3), @nuxt/ui
│     ├─ app/                   pages, components, composables
│     │  └─ composables/usePilotChat.ts   Vue port of useAgentChat (see S3)
│     ├─ server/                thin: auth, validation, forward to ENGINE
│     │  ├─ api/…               REST for UI (calls EngineApi via RPC)
│     │  ├─ routes/agents/[...].ts       session check → ENGINE.fetch
│     │  └─ routes/messengers/[...].ts   → ENGINE.fetch (raw body preserved)
│     ├─ nuxt.config.ts
│     └─ wrangler.jsonc
├─ workers/
│  └─ engine/
│     ├─ src/index.ts           exports: default fetch/email, Pilot, Mission, ThreadAgent,
│     │                         EngineApi, workflows, SkillHttpGateway, SkillStorage,
│     │                         ThinkMessengerStateAgent
│     ├─ src/agents/            hub.ts (the hub; its work is in hub/), chat.ts, mission.ts
│     ├─ src/models/            registry.ts (getModel resolution, budgets)
│     ├─ src/channels/          email.ts, pairing.ts, policies.ts
│     ├─ src/tools/             search.ts, fetch.ts, browser.ts, files.ts, docs.ts
│     ├─ src/skills/            runner.ts, gateway.ts, storage.ts, tests.ts
│     ├─ src/workflows/         research.ts, reflection.ts, export.ts
│     ├─ src/rpc/engine-api.ts
│     └─ wrangler.jsonc
├─ packages/
│  ├─ db/                       Drizzle schema + D1 migrations (shared)
│  ├─ shared/                   zod schemas, RPC types, constants
│  └─ crypto/                   AES-GCM envelope helpers, key versioning
├─ docs/
├─ .github/workflows/           CI: typecheck, test, build, preview deploy
└─ package.json                 scripts: dev, build, deploy, db:migrate, types
```

---

## 4. Data model

### 4.1 Storage split
| Store | Holds |
|---|---|
| **D1** (Drizzle) | better-auth tables; settings; model profiles; encrypted credentials; channel identities + pairing; skills registry/versions/fixtures; learning proposals; learned rules; MCP server configs; usage ledger + budgets; audit log; document index metadata |
| **DO SQLite** (Think-managed + ours) | Sessions/messages, memory blocks, FTS5 index (Think); `tool_runs`, `feedback` (ours) |
| **R2** | Uploaded files, fetched page archives, skill bundles (SKILL.md + scripts), reflection logs, exports |
| **Vectorize** (or AI Search for documents) | Long-term semantic recall across sessions + documents. Agent Memory is an optional adapter later (was private beta). |
| **Artifacts** (optional, beta) | Git history of skills — v2 |

### 4.2 D1 tables (sketch — app tables beyond better-auth)
```
settings(key PK, value_json, updated_at)
model_profiles(id, role[chat|background|reflection|coding|vision], provider[workers_ai|gateway_catalog|gateway_byok|direct_byok],
               model, byok_alias?, credential_id?, fallback_json, max_output_tokens, enabled)
credentials(id, user_id, name UNIQUE, kind[llm|tool], header_name, header_prefix,
            allowed_hosts_json, ciphertext, iv, key_version, updated_at)
channel_identities(id, user_id, platform, platform_user_id, display, verified_at, UNIQUE(platform, platform_user_id))
pairing_requests(id, platform, platform_user_id, code, expires_at, status)
skills(id, slug UNIQUE, current_version_id, status[draft|active|disabled], created_at)
skill_versions(id, skill_id, version, code_hash, r2_prefix, manifest_json, input_schema_json,
               network_mode, allowed_hosts_json, secret_names_json, policy_hash,
               created_by[user|agent|reflection], approved_by?, approved_at?, UNIQUE(skill_id, version))
skill_fixtures(id, skill_id, input_json, expect_json?, source_run_id?, kind[pass|fail_regression])
learning_proposals(id, user_id, scope[global|mission], mission_id?, target_type[skill_patch|rule|memory_prune|permission_request],
                   summary, payload_json, test_report_json?, status, created_at, reviewed_at)
learned_rules(id, user_id, scope, mission_id?, text, provenance_json, active, created_at)
mcp_servers(id, user_id, name, url, auth_kind, credential_id?, enabled)
usage_ledger(id, user_id, ts, agent, model, input_tokens, output_tokens, cost_usd_est, channel)
budgets(user_id, daily_usd, monthly_usd, per_turn_usd, hard_stop)
audit_log(id, user_id, ts, actor, action, target, detail_json)
documents(id, user_id, r2_key, mime, title, indexed_at, status)
```

### 4.3 DO tables (ours, alongside Think's)
```
tool_runs(id, tool, skill_version_id?, args_json, ok, error, duration_ms, channel, reflected_at?, created_at)
feedback(id, message_id, kind[thumbs_up|thumbs_down|correction], text?, created_at)
```

---

## 5. Core subsystems

### 5.1 Models & cost control (`workers/engine/src/models`)
- `Hub.getModel()` reads the active `model_profiles` row for the turn's role (chat by default) via `getConfig()` cache; returns `createAI({ binding: env.AI, id: gatewayId, metadata })(…)`.
  - Workers AI: `ai('@cf/…')`
  - Gateway catalog / Unified Billing: `ai('provider/model')`
  - Gateway-stored BYOK: `ai('provider/model', { byokAlias })`
  - Direct BYOK: `ai(createAnthropic({ apiKey: decrypt(cred) })('model'), { vendorKey: 'request' })`
- `getGateway(model)` sets gateway id + `cf-aig-metadata` (user, channel, agent) for spend logs (verify behaviour of issue #2262 fix in S4).
- Model IDs are **data, not code**: setup wizard ships sensible defaults, user edits in Settings.
- Fallbacks are explicit per role; **coding/reflection roles never silently fall back to a small model** (fail visibly).
- **Budgets**: `beforeTurn` checks the ledger against `budgets`; `onStepEnd` records usage. Hard stop → polite refusal on the channel + UI banner. AI Gateway rate limits as a second line.

### 5.2 Auth (`apps/web`)
- better-auth with Drizzle/D1, **instance created per request** (no module singleton), `CF-Connecting-IP` for rate limiting, `waitUntil` passed, no KV secondary storage.
- Plugins: passkey, API keys (for CLI/automation and later MCP), optional GitHub OAuth.
- Owner mode: first sign-up = owner; `settings.signup_open=false` afterwards. Multi-user later = flip flag + invite flow.
- Engine trusts calls arriving over the service binding; the web Worker attaches `x-nuxpilot-user` after verifying the session (engine has no public surface, so header can't be spoofed externally).

### 5.3 Channels
All messenger webhooks: `https://<web>/messengers/<platform>/webhook` → web forwards raw request to engine → engine forwards to the owner's `Hub` instance (`getAgentByName`), where Think matches the path in the agent's `onRequest` (provider signature verified by adapter `verifyWebhook` / secret token).

| Channel | Implementation | Platform caveats to document |
|---|---|---|
| Web | Think `web` channel over WS via `/agents/*` proxy | — |
| Telegram | `telegramMessenger()` from `@cloudflare/think/messengers/telegram` | `secretToken` required |
| WhatsApp | `chatSdkMessenger({ adapter: whatsapp(...) })` with `@chat-adapter/whatsapp` (Cloud API) | Meta Business app; **24-hour customer-service window** — proactive messages outside it need approved templates; test number limited recipients |
| Facebook Messenger | `chatSdkMessenger` + `@chat-adapter/messenger` | Needs a Facebook Page + Meta app; personal use works with app roles in dev mode (verify); 24h standard messaging window |
| X | `chatSdkMessenger` + `@chat-adapter/x` (API v2 + Activity API) | **X API is pay-per-use credits** — every call costs; show cost warning in setup; DMs must be open |
| Email | First-party `agents/email`: `routeAgentEmail` in the engine `email()` handler → `Hub.onEmail()` → `runTurn({ channel: 'email', mode: 'submit' })`; replies with `sendEmail()` + secure-reply resolver | Needs a domain on Cloudflare (Email Routing). Verify sender against owner identities + SPF/DKIM pass. Thread via `In-Reply-To`. |
| Free extras | Slack, Discord, Instagram, Teams via other Chat SDK adapters | later, near-zero effort |

**Identity & pairing (critical — Think has no owner allow-list):**
- Implemented via the messenger `conversation` resolver: unknown senders → `{ target: "subagent", agentClass: PairingGate }`, a non-model target that only replies with pairing instructions (prototype in Phase 0).
- Unknown sender on any platform → no agent turn. Bot replies once with a 6-digit pairing code (rate limited); owner approves in **Settings → Channels** (or by sending the code from an already linked channel). Creates `channel_identities` row.
- Messenger `conversation` resolver: linked identity → that user's `Hub`; group chats → `ThreadAgent` (only if group is allow-listed); everything else dropped.
- Per-channel policy via `configureChannels()`: tool allow-list (e.g. no skill authoring / no secrets tools from X), `maxTurns`, formatting instructions (Markdown vs plain text per platform).
- Proactive delivery (`deliverNotice`) respects platform windows; falls back to email/web if WhatsApp/Messenger window closed.

### 5.4 Tools (built-in)
- **Web search**: provider interface (Brave / Tavily / Exa — user picks, key in credentials).
- **Fetch → markdown**: Think `createFetchTools()` (allow-listed, read-only) + Browser Run markdown/quick actions for JS pages; Kitesurf via `browser=kitesurf` where it works.
- **Browser session**: Browser Run with Live View for human-in-the-loop logins (opt-in, approval required).
- **Files & documents**: upload to R2, index to Vectorize/AI Search, cite in answers.
- **MCP client**: Think `includeMcpTools`; UI to add/remove remote MCP servers (OAuth handled by Agents SDK).
- **Scheduling**: natural-language → Think scheduled tasks; results delivered to chosen channel.
- **Memory**: Think writable `memory` blocks (user profile, preferences, ongoing projects) + semantic recall tool over Vectorize.
- **Approvals**: risky tools (send email to third parties, post publicly on X, spend > threshold, browser login, new skill permissions) require approval — in web UI or via inline buttons on Telegram/Messenger (Think actions).

### 5.5 Skill Forge
- **Format**: Agent Skills (`SKILL.md` + `scripts/*.js` + `fixtures/`) — interoperable with Hermes / Claude skills. Bundles in R2 under `skills/<slug>/v<n>/`.
- **Loading**: Think `getSkills()` returns active skill versions (current pointer); `getSkillScriptRunner()` = our Dynamic Worker runner.
- **Runner**: `env.LOADER.get(\`skill:${slug}:${code_hash}:${policy_hash}\`, build)` for active; `LOADER.load()` for drafts/tests. `globalOutbound` = `null` or `SkillHttpGateway` (props: skill id, allowed hosts, **secret names**). `env` = `{ STORAGE: SkillStorage({ prefix }) }` only.
- **Gateway**: HTTPS only, exact-host allow-list, redirects manual and re-validated, request/response size caps, timeout, strip auth headers from skill, inject decrypted secret only where host ∈ skill.allowed ∩ secret.allowed, audit every call.
- **Authoring**: agent drafts skill → runs fixtures in `LOADER.load` → creates proposal with test report → owner approves (code diff + permission diff). Any new host/secret = `permission_request` proposal, never bundled silently.
- **Free-tier check removed** (Paid required).

### 5.6 Self-improvement loop ("What Pilot Learned")
- **Signals**: `tool_runs` (all tools), `feedback` (thumbs, explicit corrections captured by a lightweight classifier on user messages like "no, I meant…").
- **Nightly `ReflectionWorkflow`** (`schedules: ["0 3 * * *"]`, per user):
  1. Collect unreflected runs + feedback by id from each Hub/Mission (RPC), park in R2.
  2. Cheap model clusters/triages; capable (coding role) model drafts proposals.
  3. Skill patches are **tested against fixtures** (failing cases must pass, passing cases must not regress) before a proposal is created.
  4. Insert proposals (idempotent ids), mark exactly those run ids reflected.
- **Proposal types**: skill_patch, rule (global or mission scope, with provenance), memory_prune (real deletion in Vectorize/memory blocks), permission_request.
- **UI**: inbox with filters, diff + test report + permission badge, approve/reject, "run audit now".
- Approved rules injected as a delimited "Learned rules" context block (Think `configureContext`), capped and ordered.

### 5.7 Observability, safety, portability
- Think `tracing` → OTLP (optional) + Workers Logs; trace viewer in UI built from `tool_runs` + ledger.
- Untrusted content (web pages, inbound emails/messages from non-owners) wrapped/tagged; tools that act externally require approval when the turn contains untrusted content.
- **Export**: workflow writes a portable bundle (D1 rows, memory blocks, sessions, skills, documents) to R2 → download. **Import** restores. This backs up the "you own the brain" promise.
- Audit log for every config/secret/permission/approval change.

---

## 6. Nuxt 4 → 5 readiness rules
- `nuxt.config.ts`: `future: { compatibilityVersion: 5 }`, Nitro preset `cloudflare_module`, install `nitro` (v3 RC) not `nitropack`.
- **Explicit imports in `server/`** (Nuxt 5 disables server auto-imports).
- Handlers stay thin: auth → validate (zod) → `EngineApi` RPC / `ENGINE.fetch`. No business logic in `server/`.
- Use web-standard `Request`/`Response`; avoid Nitro v2-only APIs (`event.context.cloudflare`), use `cloudflare:workers` `env`.
- UI: `@nuxt/ui` v4, Pinia only if needed (prefer composables), typed pages.
- Cutover task (when Nuxt 5 stable): bump `nuxt`, remove compat flag, run `nuxi upgrade`, re-run e2e. Should be ~1 day.

---

## 7. Phased delivery

### Phase 0 — Spikes (≈1 week). Each ends in go / fallback.
| # | Spike | Pass criteria | Fallback |
|---|---|---|---|
| S1 | Nuxt 4.7 + compat 5 + nitro v3 builds & deploys to Workers with D1 + service binding | `/api/health` hits engine via RPC in prod | `nitropack` v2 until Nuxt 5 stable |
| S2 | WS proxy: Nuxt route → `ENGINE.fetch(request)` → Think agent WS | Chat streams, reconnect + resume works | Short-lived signed ticket; browser connects to engine route on same zone |
| S3 | Vue client: `usePilotChat` on `AgentClient` + Think chat protocol (`cf_agent_chat_*`) with `@ai-sdk/vue` `useChat` | Send, stream, stop, resume, tool approval UI | Port `useAgentChat` logic directly onto the WS protocol |
| S4 | Models: Workers AI, gateway catalog, `byokAlias`, direct BYOK `vendorKey:'request'`; `getGateway` metadata | All four stream a tool-calling turn; spend logged with metadata | Override `resolveModel` |
| S5 | Telegram messenger through web→engine forward; conversation resolver to owner's root instance; nested sub-agents | Owner DM continues the web session's memory | One messenger root per install routing to per-user sub-agents |
| S6 | Dynamic Worker skill with gateway + secret injection by name | Allowed host works, disallowed blocked, secret never visible to skill | — (core feature) |
| S7 | Email: Routing → `email()` → custom channel → reply via Email Sending | Threaded reply arrives | — |

### Phase 1 — Foundation (≈1–2 weeks)
Monorepo, CI (typecheck, vitest with `@cloudflare/vitest-plugin` (formerly `vitest-pool-workers`), build), Drizzle schema + migrations, better-auth owner mode + passkeys, crypto package, settings + model profiles UI, setup wizard (provider keys, gateway, defaults), `pnpm run deploy` with Wrangler auto-provisioning, "Deploy to Cloudflare" button, health page.
**Exit**: fresh account → deploy → sign up → chat with Workers AI model.
**Status (2026-12-23):** built and deployed; see [PHASE1.md](PHASE1.md). Carried to Phase 2: engine tests on `vitest-pool-workers` (only the crypto package has tests so far), the "Deploy to Cloudflare" button, and `@nuxt/ui` (the UI is plain CSS for now; done in Phase 2).

### Phase 2 — Core assistant (≈2–3 weeks)
`Hub` Think agent, web chat UI (sessions list, search, regenerate, attachments), memory blocks UI (view/edit), built-in tools (search, fetch, Browser Run, files/docs + indexing), MCP server management, approvals, usage ledger + budgets, trace viewer, feedback buttons.
**Exit**: daily-drivable web assistant with BYOK frontier model and hard budget caps.
**Status (2026-12-23):** mostly done (multi-chat hub + chat facets, chat UI, web search/fetch, shared memory, usage ledger, budget caps, feedback, MCP connectors with approvals, file browser, attachments); see [PHASE2.md](PHASE2.md).

### Phase 3 — Channels (≈2–3 weeks)
Identity + pairing, per-channel policies, Telegram → Email → WhatsApp → Messenger → X (in that order: effort/approval friction rises), proactive delivery with window fallbacks, per-platform formatting, setup guides per platform in docs.
**Exit**: same assistant reachable from all six channels; strangers can't reach it.

**Status (2026-12-23):** in progress; see [PHASE3.md](PHASE3.md). Built: identity and pairing, per-channel policy, Telegram, email in and out, WhatsApp, Messenger and X connected from Settings, messages Pilot starts (web always, plus one app or email, with fallback). Left: testing against the real platforms.

### Phase 4 — Schedules & missions (≈1–2 weeks)
Natural-language schedules, `Mission` sub-agents, `ResearchWorkflow` (ThinkWorkflow `step.prompt()`), briefings delivered to chosen channel, missions UI.
**Exit**: "every weekday 8am send me a brief on X to Telegram" works end-to-end.

**Status (2026-12-23):** built; see [PHASE4.md](PHASE4.md). Reminders and tasks from chat or the Tasks page (Think scheduled tasks plus one-off times), per-task Missions that run unattended, and deep research with `ResearchWorkflow`, all delivered through `notifyOwner`.

### Phase 5 — Skill Forge (≈2 weeks)
Agent Skills loader, Dynamic Worker runner, gateway + storage capabilities, fixtures + test runner, authoring flow, skill library UI (versions, diff, rollback, permissions), import of external Agent Skills (instructions-only first).
**Exit**: agent writes a skill, tests it, owner approves, it's used in later turns.

**Status (2026-12-23):** built; see [PHASE5.md](PHASE5.md). Pilot writes skills with `propose_skill`; fixtures run in Dynamic Workers behind the host-allowlist gateway; the Skills page reviews (diff, permissions, tests), approves, rolls back and imports SKILL.md; tool secrets are injected by the gateway only for hosts the owner lists. Storage capabilities for scripts are deferred.

### Phase 6 — Reflection loop (≈1–2 weeks)
Signal capture, ReflectionWorkflow, tested proposals, "What Pilot Learned" inbox, learned-rules context block with provenance, memory prune.
**Exit**: a seeded failure produces a tested skill patch proposal overnight.

**Status (2026-12-23):** built; see [PHASE6.md](PHASE6.md). Signals from tool runs, ratings and corrections; nightly `ReflectionWorkflow` in a tool-less Reflector facet; tested skill fixes through the Skill Forge; rule and memory suggestions on the Learned page; approved rules in every chat. Mission-scoped rules and permission requests deferred.

### Phase 7 — Hardening & release (≈2 weeks)
Export/import, update path (migrations on deploy, version check banner), prompt-injection review & red-team script, rate limits, docs site (nuxpilot.dev), Nuxt 5 cutover if stable, v1.0 tag.

**Status (2026-12-23):** mostly built; see [PHASE7.md](PHASE7.md). Export/import (zip, merge-only), version check, taint gate on connector tools, red-team script (3/3 pass locally), rate limits. Waiting: the docs site and v1.0 tag (until the name is chosen) and the Nuxt 5 cutover (Nuxt 5 is at 5.0.0-alpha.0).

**Testing:** unit, integration (real Workers runtime), Playwright end-to-end tests with a scripted model, and manual real-model scripts; see [TESTING.md](TESTING.md).

Rough total: **14–20 weeks** solo part-time-heavy; phases 3–6 can be reordered.

---

## 8. Later (v1.x / v2)
Pilot as an MCP server (OAuth via better-auth), multi-user/household, Slack/Discord/Instagram channels, voice (Think voice channel + Workers AI STT/TTS), Python "heavy mode" via Sandbox SDK, Agent Memory adapter, Artifacts-backed skills with git clone, PWA + push notifications, importing OpenClaw/Hermes configs.

---

## 9. Risks & mitigations
| Risk | Mitigation |
|---|---|
| Think is experimental; API churn (e.g. `configureSession`→`configureContext`) | Pin exact versions (`@cloudflare/think`, `agents`, `@cloudflare/computer`); all Think usage behind `workers/engine/src/agents/*` + a thin adapter; Renovate PRs with e2e gate |
| No official Vue client | Spike S3; own composable kept small and tested against protocol |
| Nitro v3 still RC | Spike S1; `nitropack` fallback is a dependency swap |
| Meta (WhatsApp/Messenger) setup friction, 24h windows | Step-by-step guides; window-aware delivery fallback |
| X API costs | Opt-in, cost warning, per-channel budget |
| Prompt injection via channels/web content | Pairing, untrusted tagging, approvals for external actions, no skill authoring from untrusted channels |
| Dynamic Workers / Kitesurf / Artifacts beta changes | Feature-isolated modules; Chromium fallback for Kitesurf |
| Cost surprises for self-hosters | Budgets with hard stop, Workers AI defaults for background roles, usage dashboard |

---

## 10. Pinned versions (verify at Phase 0)
Pinned exactly in Phase 0: `@cloudflare/think` 0.26.1 · `agents` 0.38.1 · `@cloudflare/computer` 0.10.0 (Think peer range; not 0.11) · `ai` 7.1.18 · `@ai-sdk/vue` 4.0.208 · `@ai-sdk/anthropic` 4.0.127 · `zod` 4.6.7 · `wrangler` 4.177 · `nuxt` 4.7.1 · `nitro` 3.0.261221-rc · **TypeScript 5.9.3** (TS 7 breaks vue-tsc) · `better-auth` 1.7.31 (+ `@better-auth/passkey`, `@better-auth/api-key`) · `drizzle-orm` 0.45.4 · `drizzle-kit` 0.31.11 · `vitest` 4.1.12 · `@cloudflare/vitest-plugin` 1.13.2 (+ `esbuild` 0.28.2, which lowers decorators in tests) · `@cloudflare/codemode` 0.5.11 · `@ai-sdk/openai` 4.0.143 · `@ai-sdk/google` 4.0.148 · Node 24 LTS · `compatibility_date` 2026-12-01.
