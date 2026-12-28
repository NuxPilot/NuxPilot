# Phase 2: Core assistant

Status: **most of Phase 2 built, tested locally, deployed.**

## Topology change

Think holds exactly one conversation per agent instance. Multiple chats therefore need one agent per conversation.

```
Hub (top-level DO, one per user, name = user id)   ← hub: chat list (agent state), shared
  │                                                     workspace, messenger webhooks, later MCP
  ├── Chat "main"  (facet)   ← pinned; Telegram/email/... post here; cannot be deleted
  ├── Chat "<id>"  (facet)   ← one per conversation
  └── PairingGate  (facet)   ← strangers on channels
```

- **Browser connections:** the browser opens one socket to the hub (`/agents/hub/<uid>`) for the sidebar and one to the active chat (`/agents/hub/<uid>/sub/chat/<id>`).
- **Two gates:**
  - The web route forwards only those two path shapes, and only for the signed-in user.
  - The hub's `onBeforeSubAgent` refuses chat ids it doesn't know. The browser sees close code 4404.
- **Startup rule:** do not spawn a facet inside the hub's `onStart`. The child calls back into the parent while `blockConcurrencyWhile` is held, and the parent deadlocks. The main chat is therefore created lazily: in a detached task, and on demand in `onBeforeSubAgent`.

## Done

| Feature | Where |
|---|---|
| Multiple chats: sidebar with search, create, rename and delete; auto-title from the first message; last-message preview | `agents/hub.ts`, `ChatList.client.vue`, `useHub.ts` |
| Chat UI: Markdown (raw HTML off), collapsed reasoning, tool-call rows, approval buttons, copy, retry, clear, feedback, resume after reload | `PilotChat.client.vue`, `usePilotChat.ts` |
| Web search and web fetch through the existing AI binding, with no extra keys | `agents/chat.ts` (`agents/websearch`, `agents/webfetch`) |
| Shared memory and custom instructions as D1-backed context blocks; the model writes memory, the owner edits both in Settings | `memory.ts`, `/api/settings/memory` |
| Usage ledger (one row per model step) and cost estimates from owner-entered prices | `usage.ts`, `/api/usage` |
| Hard daily and monthly budget caps, checked before every turn | `usage.ts` `budgetStatus`, `/api/settings/budget` |
| Feedback (👍/👎 per message) stored for the reflection loop | `/api/feedback`, `feedback` table |
| Tool failures logged with the detail the model does not see | `Chat.afterToolCall` |
| Migration `0001_phase2` | `packages/db/migrations` |
| Connectors (MCP): add by URL, with OAuth sign-in or a bearer token; reconnect and remove; tools shared by every chat | `agents/hub.ts`, `mcp.ts`, `Connectors.client.vue` |
| Tool approvals: per-connector policy (`auto` asks before tools not marked read-only, `always`, `never`); approve or deny in the chat | `mcp.ts` `needsApproval`, `PilotChat.client.vue` |
| Shared workspace file browser: list, upload (25 MB), download (always as an attachment), delete; paths kept inside `/workspace` | `files.ts`, `FileBrowser.client.vue`, `/files` |
| Attachments: images go to the model inline; other files are saved to `/workspace/uploads/<date>/` and named in the message, so any model can `read` them | `PilotChat.client.vue` |
| Document search: full-text (SQLite FTS5, BM25) index of the workspace in the hub's own storage. Text and code are read directly; PDF, Word, ODT and spreadsheets go through Workers AI `toMarkdown`. It refreshes lazily and only re-reads changed files. Chats get a `search_files` tool, and the Files page has a search box, index status, files that failed, and "Reindex now" (which also retries failures) | `doc-index.ts`, `Chat.getTools`, `FileBrowser.client.vue` |
| Browser: one persistent Chromium (Browser Run) on the hub, one tab per chat (`scope` = chat id), shared cookies and sign-ins, closes after 10 idle minutes. Chats get a `browser` tool (the SDK's `browserTool`: the model writes CDP code that runs in a no-network Dynamic Worker); screenshots show inline in the chat with the code collapsed beside them. Settings → Browser gives the owner Live View links (to sign in to sites themselves) and a Close button | `agents/hub.ts` `runBrowser`, `Chat.#browserTool`, `BrowserPanel.client.vue` |
| Model-written chat titles: after a chat's first reply, the background model (or the default Workers AI model) names it in 2 to 6 words; the cost is recorded as agent `title`. A title you set is never replaced; the main chat keeps its name | `Chat.#writeTitle`, `titles.ts`, hub `setGeneratedTitle` |
| Reply versions: Retry keeps earlier replies. The last answer shows ‹ n / m › to page through them, and "Use this reply" brings an older one back (a copy, so the session tree is never rewritten) | `Chat.replyVersions` / `useReplyVersion`, `PilotChat.client.vue` |
| Agent traces: each turn's model and tool calls, tokens and timings go to dashboard → Agents over OTLP. Messages and tool payloads are recorded; system instructions (memory, custom instructions) are not | `Chat.tracing`, `otlp` binding |
| Engine tests, two vitest projects (`pnpm test`):<br>• `unit` (Node): path clamping, chunking, FTS queries, metadata stripping, MCP tool naming and approval policy, cost estimates, title cleanup<br>• `workers` (the real Worker in Miniflare via `@cloudflare/vitest-plugin`, local bindings, D1 migrations applied): files API over HTTP (upload, download headers, traversal, root delete, per-user workspaces), messenger 503 before an owner exists, hub chat create/rename/delete and titles (model title once, owner titles never replaced), document index (search, prefix, file names, stats, reindex of changed and deleted files), and credential sealing through `EngineApi` (no plaintext stored, bound to user and id, rotation, cross-user refusal, delete) | `workers/engine/test`, `vitest.config.ts` |
| UI on `@nuxt/ui` v4: a dashboard shell with a collapsible, resizable sidebar (chats, Files, Settings, user menu); a ⌘K / Ctrl+K palette (new chat, jump to chats and settings pages); light, dark or system appearance; the chat on `UChatMessages` / `UChatPrompt` (reasoning, tool rows, approvals, attachments, reply versions); Settings split into tabs (Model, Usage, Memory, Connectors, Browser, Security); modal dialogs instead of `confirm()` / `prompt()`, and toasts for results. No third-party requests: system fonts, and Lucide icons bundled and served by our own Worker | `app/layouts/default.vue`, `AppSearch`, `UserMenu`, `PilotChat`, `pages/settings/*`, `useDialogs.ts` |
| `scripts/hub-call.mjs`: sign in and call any hub callable from the terminal (for example `indexStats`) | `apps/web/scripts` |

## Verified

`scripts/smoke-chat.mjs`, run locally, checks:

- The hub refuses a socket with no cookie, and another user's hub is refused.
- An unknown chat id is refused with close code 4404.
- The hub lists the main chat.
- The main chat streams.
- Create → chat → delete works, and the auto-title is set.

Also checked:

- **Memory:** the model saved "favourite colour teal / lives in Leeds" to D1, and it shows in Settings.
- **Budget:**
  - Priced turns were recorded.
  - A cap below the spend refused the next turn with a clear message.
  - Lifting the cap restored chat.
- **Feedback:** stored.
- **Web fetch:** works.
- **Browser:** the chat and settings pages render correctly.

Connectors and files (`scripts/smoke-mcp.mjs`, plus curl and the browser):

- **Connector:** Cloudflare's public docs MCP server connected with 2 read-only tools.
  - Under the `always` policy, the call paused with `tool-approval-request`.
  - After approval, the turn continued and answered from the docs.
  - Removing the server worked.
- **File access:**
  - A file uploaded through the web was read by a chat (`BLUEHERON`).
  - `../` traversal stays inside `/workspace`.
  - Another user's files get 403; signed-out requests get 401.
- **Attachment (browser):** a `.txt` attached in chat was saved to the workspace, and the model read it and answered correctly.

Document search (local):

- A Markdown note and a PDF were uploaded through the files API.
- A chat answered "Thursday / PEREGRINE" from the note and "£812, due 14 January" from the PDF, using only `search_files`.
- Single-word, multi-word and file-name searches all hit, and the Files page search box shows highlighted snippets.
- Found and fixed along the way:
  - `toMarkdown` refuses a Blob with no MIME type.
  - It does not convert pptx, rtf or epub, so those are no longer sent to it.

Browser (local, `wrangler dev` provisions the browser):

- A chat opened the Browser Run docs page, read its heading, and returned a JPEG screenshot, which shows in the chat.
- Settings → Browser listed the open tab with a Live View link, and Close browser shut it down.
- example.com fails locally only because this machine's DNS doesn't resolve it (curl fails too).

Titles, versions, tracing (local):

- smoke-chat now waits for the model title: "Indoor basil watering frequency".
- Browser: Retry three times showed 1/2, 2/2, 3/3; paging back to 1 and "Use this reply" kept 1/3 after a reload.
- With the OTLP binding, chats still work locally; exports log `export_failed` warnings because local dev has no OTLP.

Redesign (local, `pnpm preview`): every page and settings tab checked in light and dark; chat send and stream, rename through the dialog, palette, file search, Live View status; the network log showed only localhost. smoke-chat passed with the model title "Watering indoor basil frequency". The main chat's sidebar time and preview never updated, because it predates `chat_meta` and the hub only ran an UPDATE; it now upserts.

**Production:** migration applied and both Workers deployed. Signed-out requests to every new route get 401.

## Needs your action

- **Turn on agent tracing** once for the account: dashboard → Observability → Settings → agent tracing. Until then the engine's traces are dropped. Then open dashboard → Agents → `nuxpilot-engine` to see each turn.

- **Web search returns `web_search_payment_required` (402).** The AI Gateway has no credits and no provider key for search. Add credits, or store a search-provider key in the AI Gateway (dashboard → AI → AI Gateway → `default`). Until then the model falls back to `web_fetch`. (Since December 2026 search falls back to Firecrawl or free sources instead: see docs/user/21-web-search.md.)
- Run `node apps/web/scripts/smoke-chat.mjs https://nuxpilot-web.<your-subdomain>.workers.dev <email> <password>` against production with your own account.

## Notes

- Test setup quirks (in `vitest.config.ts`): workerd cannot run decorators yet, so a small plugin runs esbuild (with `keepNames`, which the Agents SDK needs to find facet classes by name) on our sources first; facet classes are declared in `additionalExports`; the integration tests use a throwaway credentials key, never the one in `.dev.vars`.

- Local dev runs the web app with `nuxt build` and `pnpm preview` (wrangler on :8788), not `nuxt dev`. `nuxt dev` with the `cloudflare_module` preset starts Nitro's Miniflare runner, which ignores the service bindings to the engine and fails to load Vue's CommonJS build ("Cannot read properties of undefined (reading 'extend')"). That is upstream (nitro 3 rc), not our code.

- Local dev: if the web app's calls to the engine fail with "Network connection lost" after restarting the engine, the dev registry still points at the old engine. Stop both, delete `%APPDATA%\xdg.config\.wrangler\registry\nuxpilot-*`, then start the engine before the web.

- The browser tool does not ask for approval on each call, because a page visit can take several calls. The system prompt tells the model never to submit, buy, post or send unless the owner asked for exactly that, and never to type passwords or codes; the owner signs in through Live View. That is a prompt rule, not enforcement: a page could still try to steer the model. If that proves a problem, add an approval policy for the browser like the connector ones, or `guardrails.allowedDomains`.
- Browser Run bills browser time, including the 10 idle minutes before it closes.
- The browser lives on the hub because Browser Run does not yet support sub-agents. Chats reach it over RPC (`runBrowser`), so a stopped chat does not abort a running browser call; it ends at its 90-second timeout.

- Document search is keyword search, not semantic. FTS5 needs no extra service or cost, and suits "find the invoice from Hollybush". Vector search (Vectorize or AI Search) can be added on top later if keyword hits prove too literal.
- The index lives in the hub Durable Object's SQLite, next to the workspace it covers. It holds up to 2,000 files. Text is indexed up to 2 MB; converted documents up to 10 MB.

- Connector bearer tokens and OAuth tokens are stored by the Agents SDK in the hub's Durable Object storage, which only the engine can reach. They are not in D1. Since Phase 7, OAuth tokens and client information are sealed with the credentials key; bearer tokens are not yet (see PHASE7.md, Secrets at rest).
- After an OAuth sign-in for a connector, the provider redirects to `/agents/hub/<uid>/callback`. The hub then sends you to `/settings/connectors?mcp=connected`.
- The chat's tool list includes connector tools through `beforeTurn`. It changes only when connectors change, so the provider's prompt cache keeps hitting.

## Remaining for Phase 2

- Nothing planned. Phase 2 is complete once the redesign is committed and deployed.
