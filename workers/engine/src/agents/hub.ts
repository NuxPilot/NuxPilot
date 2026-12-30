import { type StreamCallback, Think, type ThinkScheduledTasks, type TurnConfig } from "@cloudflare/think";
import type { MessengerConversationTarget, MessengerEvent } from "@cloudflare/think/messengers";
import { createDb, DEFAULT_ASSISTANT_NAME, getAssistantName, revokeChatShares, type ShareView, writeAudit } from "@nuxpilot/db";
import { type AgentContext, callable } from "agents";
import { Browser, browserRun } from "agents/browser";
import { browserTool, type BrowserToolOutput } from "agents/browser/ai-sdk";
import type { AgentEmail } from "agents/email";
import type { AgentMcpOAuthProvider } from "agents/mcp/do-oauth-client-provider";
import { type BrowserSites, cleanBrowserSites, DEFAULT_BROWSER_SITES, guardrailsFor } from "../browser-sites";
import { burstSteps, type CommandName, parseCommand } from "../channels/commands";
import { findIdentity, type PendingEmail, touchIdentity } from "../channels/identity";
import type { VoiceSettings } from "../channels/voice";
import type { SetupFetch, WebhookSetup } from "../channels/webhook-setup";
import { chatExcerpt, type ChatHit, ChatIndex } from "../chat-index";
import { DocIndex, type SearchHit } from "../doc-index";
import { handleFiles } from "../files";
import type { ReflectionInput } from "../learning/reflect";
import type { SignalInput } from "../learning/signals";
import { LearningStore, type ProposalView, type RuleView, type RunView } from "../learning/store";
import { type ApprovalPolicy, connectorError, contentToText, type McpCallResult, type McpHost, type McpToolDescriptor } from "../mcp";
import { checkKeyHeader, ConnectorAuthProvider, SealedOAuthStorage, sendKeyHeaders, withoutBearer } from "../mcp-sealed-storage";
import type { WebSearchResponse } from "agents/websearch";
import { ChatGptSignIn, type ChatGptStatus } from "../models/chatgpt-signin";
import { defaultProfile, resolveModel } from "../models/registry";
import type { VendorModel } from "../models/vendor-models";
import type { Bundle } from "../portability/bundle";
import type { ForeignFile } from "../portability/foreign";
import { projectContext, ProjectStore, type ProjectSummary } from "../projects";
import { previewText } from "../push";
import type { PriorReport, ResearchProgress, ResearchResult } from "../research/report";
import { ResearchStore, type ResearchView } from "../research/store";
import { workspacePath } from "../run-code";
import type { SkillDraft, TestReport } from "../skills/forge";
import { SkillStore, type SkillSummary, type VersionDetail } from "../skills/store";
import { chatImageKeys, StoredFiles } from "../stored-files";
import { formatLocal, validTimezone } from "../tasks/schedule";
import { type TaskInput, TaskStore, type TaskView } from "../tasks/store";
import { recordWorkersAi } from "../usage";
import { EMBEDDING_MODEL, VectorIndex, workersAiEmbedder } from "../vectors";
import { Caller, type TokenCount } from "./caller";
import { Chat } from "./chat";
import { Helper } from "./helper";
import { CommandDesk } from "./command-desk";
import { burstMessages, messageIds, ownBurst } from "./message-text";
import { Backup } from "./hub/backup";
import { ChannelSetup } from "./hub/channel-setup";
import { ChannelStore } from "./hub/channel-store";
import { DocumentExports } from "./hub/document-exports";
import { ForeignImport } from "./hub/foreign-import";
import { InboundEmail } from "./hub/inbound-email";
import { Media } from "./hub/media";
import { MessengerCommands } from "./hub/messenger-commands";
import { MessengerMounts } from "./hub/messenger-mounts";
import { type NoticeOptions, OwnerNotices } from "./hub/owner-notices";
import { PushNotices } from "./hub/push-notices";
import { Reflection } from "./hub/reflection";
import { sealedStore } from "./hub/sealed-store";
import { WebSearches, type WebSearchStatus } from "./hub/web-search";
import { ResearchRuns } from "./hub/research-runs";
import { ChatShares } from "./hub/shares";
import { SkillForge } from "./hub/skill-forge";
import { SkillLearning } from "./hub/skill-learning";
import { TaskRuns } from "./hub/task-runs";
import { TelegramApprovals } from "./hub/telegram-approvals";
import {
  type ChannelsOverview,
  type ChatSummary,
  type ForeignChoices,
  type ForeignPreview,
  type ForeignReport,
  type ForgeSkillEntry,
  type HubState,
  type ImportReport,
  MAIN_CHAT_ID,
  type McpServerView,
  type NoticeResult,
  type OpenedFile,
  type PushDevice,
} from "./hub/types";
import { VoiceReplies } from "./hub/voice-replies";
import { PairingGate } from "./pairing-gate";

export { MAIN_CHAT_ID } from "./hub/types";
export type {
  OpenedFile,
  ImportReport,
  ForeignChoices,
  ForeignPreview,
  ForeignReport,
  ForgeSkillEntry,
  ChatSummary,
  NoticeResult,
  PushDevice,
  ChannelHealth,
  ChannelsOverview,
  HubState,
  McpServerView,
} from "./hub/types";

/** "Thursday 24 December 2026": a past message's day in the owner's timezone. */
const dayLabel = (at: number, tz: string) => formatLocal(at, tz).replace(/, \d{2}:\d{2}$/, "");

const titleFrom = (text: string) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 48 ? `${t.slice(0, 47)}…` : t;
};

/**
 * The owner's hub: one instance per user (name = user id). Owns the chat list, the shared
 * workspace, messenger webhooks and (later) MCP servers and schedules. Conversations are `Chat`
 * facets; the hub's own Think chat stays dormant.
 */
export class Hub extends Think<Env, HubState> implements McpHost {
  // One object per area, each in agents/hub/. The hub keeps the methods the web app and the chats
  // call (a Durable Object's RPC surface is its own methods) and hands them on.
  readonly shares = new ChatShares(this);
  readonly media = new Media(this);
  readonly channelStore = new ChannelStore(this);
  readonly mounts = new MessengerMounts(this);
  readonly commands = new MessengerCommands(this);
  readonly approvals = new TelegramApprovals(this);
  readonly channelSetup = new ChannelSetup(this);
  readonly push = new PushNotices(this);
  readonly notices = new OwnerNotices(this);
  readonly voiceReplies = new VoiceReplies(this);
  readonly taskRuns = new TaskRuns(this);
  readonly researchRuns = new ResearchRuns(this);
  readonly forge = new SkillForge(this);
  readonly skillLearning = new SkillLearning(this);
  readonly reflection = new Reflection(this);
  readonly documents = new DocumentExports(this);
  readonly backup = new Backup(this);
  readonly foreignImport = new ForeignImport(this);
  readonly inboundEmail = new InboundEmail(this);
  readonly webSearches = new WebSearches(this);

  initialState: HubState = { chats: [], projects: [] };
  /** The hub never chats, so Think need not convert MCP schemas for it. */
  includeMcpTools = false;

  // Read by Browser Run each time a browser starts, so the owner's site limits (Settings →
  // Browser) are set here before every browser call; changing them closes the open browser.
  #browserOptions: { keepAliveMs: number; guardrails?: ReturnType<typeof guardrailsFor> } = { keepAliveMs: 10 * 60_000 };

  /**
   * One persistent Chromium (Browser Run) for every chat: cookies and logins are shared, and
   * each chat drives its own tab (scope = chat id). It closes itself after 10 idle minutes.
   * Browser Run must live on a top-level object, so chats reach it through `runBrowser`.
   */
  browser = new Browser({ provider: browserRun(this.env.BROWSER, this.#browserOptions) });
  #browserTools = new Map<string, ReturnType<typeof browserTool>>();

  constructor(ctx: AgentContext, env: Env) {
    super(ctx, env);
    this.lifecycle.use(this.browser);
    sendKeyHeaders(this.mcp, (serverId) => {
      const provider = this.createMcpOAuthProvider("https://unused.invalid/callback") as ConnectorAuthProvider;
      provider.serverId = serverId;
      return provider;
    });
  }

  getModel() {
    // Required by Think; the hub never runs a turn (see beforeTurn).
    return resolveModel(this.env, defaultProfile(this.env), { agent: "hub", user: this.name });
  }

  async beforeTurn(): Promise<TurnConfig | void> {
    throw new Error("The hub does not chat. Open a chat instead.");
  }

  async onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS chat_meta (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      preview TEXT,
      titled INTEGER NOT NULL DEFAULT 0
    )`;
    // Added after release: older hubs need the column.
    if (!this.sql<{ name: string }>`PRAGMA table_info(chat_meta)`.some((c) => c.name === "archived_at")) {
      this.sql`ALTER TABLE chat_meta ADD COLUMN archived_at INTEGER`;
    }
    if (!this.sql<{ name: string }>`PRAGMA table_info(chat_meta)`.some((c) => c.name === "project_id")) {
      this.sql`ALTER TABLE chat_meta ADD COLUMN project_id TEXT`;
    }
    this.projects.init();
    this.docs.init();
    this.chatIndex.init();
    this.vectors.init();
    this.sql`CREATE TABLE IF NOT EXISTS mcp_policy (server_id TEXT PRIMARY KEY, policy TEXT NOT NULL)`;
    await this.sealConnectorBearers().catch((err) => console.error("[mcp] sealing bearer tokens", String(err)));
    // OAuth for connectors completes in a browser tab: send it back to Settings.
    this.mcp.configureOAuthCallback({
      customHandler: (result) => {
        const q = result.authSuccess ? "connected" : `error:${encodeURIComponent(String(result.authError ?? "failed")).slice(0, 200)}`;
        return new Response(null, { status: 302, headers: { Location: `/settings/connectors?mcp=${q}` } });
      },
    });
    // Daily file upkeep (stored-files.ts). Cron schedules are idempotent: one row however often this runs.
    if (this.env.FILES) void this.schedule("17 4 * * *", "sweepFiles").catch((err) => console.error("[files] sweep schedule", err));
    this.refresh();
    // Not awaited: spawning a facet inside onStart deadlocks (the child calls back into this
    // object while its startup still holds blockConcurrencyWhile). It runs once onStart returns.
    void this.ensureMain().catch((err) => console.error("[hub] main chat", err));
  }

  // ---- Browser-callable (the web app pins the connection to the signed-in owner) -------------

  @callable()
  async createChat(opts?: { title?: string; projectId?: string | null }): Promise<ChatSummary> {
    const project = opts?.projectId ? this.projects.get(opts.projectId) : null;
    if (opts?.projectId && !project) throw new Error("That project no longer exists.");
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    const chat = await this.spawn(id, opts?.title?.trim() || "New chat", Boolean(opts?.title?.trim()));
    if (!project) return chat;
    this.sql`UPDATE chat_meta SET project_id = ${project.id} WHERE id = ${id}`;
    this.refresh();
    return { ...chat, projectId: project.id };
  }

  @callable()
  async renameChat(id: string, title: string): Promise<void> {
    const t = title.trim().slice(0, 120);
    if (!t || !this.hasSubAgent(Chat, id)) return;
    // titled: 0 none, 1 placeholder from the first message, 2 final (model-written or yours).
    this.sql`UPDATE chat_meta SET title = ${t}, titled = 2 WHERE id = ${id}`;
    this.refresh();
  }

  @callable()
  async deleteChat(id: string): Promise<void> {
    if (id === MAIN_CHAT_ID) throw new Error("The main chat cannot be deleted");
    await this.deleteSubAgent(Chat, id);
    this.sql`DELETE FROM chat_meta WHERE id = ${id}`;
    this.chatIndex.forget(id);
    this.refresh();
    await this.media.deleteChatImages(id);
    await revokeChatShares(createDb(this.env.DB), this.name, id).catch((err) => console.warn("[shares] revoke on delete", String(err)));
  }

  // ---- Share links: a frozen, read-only copy of a chat's text at /s/<token> --------------------

  @callable()
  async shareChat(chatId: string, days: number | null): Promise<{ token: string; share: ShareView }> {
    return this.shares.shareChat(chatId, days);
  }

  @callable()
  async listShares(chatId?: string): Promise<ShareView[]> {
    return this.shares.listShares(chatId);
  }

  @callable()
  async revokeShare(id: string): Promise<boolean> {
    return this.shares.revokeShare(id);
  }

  /** Put a chat in a project, or take it out (null). Its files stay where they are. */
  @callable()
  async moveChat(id: string, projectId: string | null): Promise<void> {
    if (id === MAIN_CHAT_ID) throw new Error("The main chat cannot be moved into a project");
    if (!this.hasSubAgent(Chat, id)) return;
    if (projectId && !this.projects.get(projectId)) throw new Error("That project no longer exists.");
    this.sql`UPDATE chat_meta SET project_id = ${projectId || null} WHERE id = ${id}`;
    this.refresh();
  }

  // ---- Projects: groups of chats and research with a folder and instructions ----------------

  #projects?: ProjectStore;
  get projects(): ProjectStore {
    this.#projects ??= new ProjectStore(this.sql.bind(this) as never);
    return this.#projects;
  }

  @callable()
  async createProject(input: { name: string; instructions?: string }): Promise<ProjectSummary> {
    const row = this.projects.create({ name: input?.name, instructions: input?.instructions });
    await this.workspace.fs.mkdir(this.projects.folder(row), { recursive: true });
    this.refresh();
    return this.projects.summary(row);
  }

  @callable()
  async updateProject(id: string, patch: { name?: string; instructions?: string }): Promise<ProjectSummary> {
    const row = this.projects.update(id, { name: patch?.name, instructions: patch?.instructions });
    this.refresh();
    return this.projects.summary(row);
  }

  /** Its chats and research leave the project; nothing is deleted, the folder and files included. */
  @callable()
  async deleteProject(id: string): Promise<void> {
    this.sql`UPDATE chat_meta SET project_id = NULL WHERE project_id = ${id}`;
    this.researchStore.clearProject(id);
    this.projects.delete(id);
    this.refresh();
  }

  /** RPC for a chat's "project" context block. */
  async projectContext(chatId: string): Promise<string> {
    const row = this.projects.get(this.#projectIdOf(chatId));
    return projectContext(row, row ? this.projects.folder(row) : null, row ? this.researchStore.projectReports(row.id) : []);
  }

  /** RPC: the project a chat is in, for the research tool. */
  async chatProjectId(chatId: string): Promise<string | null> {
    return this.#projectIdOf(chatId);
  }

  /** A chat's project, or for a research job's Researcher (research-<id>), the job's project. */
  #projectIdOf(chatId: string): string | null {
    if (chatId.startsWith("research-")) return this.researchStore.get(chatId.slice("research-".length))?.project_id ?? null;
    return this.sql<{ project_id: string | null }>`SELECT project_id FROM chat_meta WHERE id = ${chatId}`[0]?.project_id ?? null;
  }

  /** Archive (hide from the list, keep everything) or unarchive. A new message unarchives too. */
  @callable()
  async archiveChat(id: string, archived = true): Promise<void> {
    if (id === MAIN_CHAT_ID) throw new Error("The main chat cannot be archived");
    if (!this.hasSubAgent(Chat, id)) return;
    this.sql`UPDATE chat_meta SET archived_at = ${archived ? Date.now() : null} WHERE id = ${id}`;
    this.refresh();
  }

  // ---- Document search over the shared workspace ----------------------------------------------

  #docs?: DocIndex;
  get docs(): DocIndex {
    this.#docs ??= new DocIndex(this.sql.bind(this) as never, this.files, this.env.AI, this.vectors);
    return this.#docs;
  }

  // ---- Files: the workspace, with bulky files in R2 (see stored-files.ts) ---------------------

  #files?: StoredFiles;
  get files(): StoredFiles {
    this.#files ??= new StoredFiles(this.workspace, this.env.FILES, this.name);
    return this.#files;
  }

  /** Daily, and soon after a delete: move bulky files the assistant wrote to R2, drop objects nothing uses. */
  async sweepFiles(): Promise<{ moved: number; removed: number }> {
    const result = await this.files.sweep(async (chatId) => {
      if (!this.reflection.chatIds().has(chatId) || !this.hasSubAgent(Chat, chatId)) return null;
      return chatImageKeys(await (await this.subAgent(Chat, chatId)).getMessages());
    });
    if (result.moved || result.removed) console.log("[files] sweep", JSON.stringify(result));
    return result;
  }

  async openStoredFile(input: string): Promise<OpenedFile> {
    return this.media.openStoredFile(input);
  }

  #sweepSoon() {
    void this.schedule(120, "sweepFiles", undefined, { idempotent: true }).catch((err) => console.error("[files] sweep schedule", err));
  }

  /** RPC for chats (the `search_files` tool). */
  async searchDocuments(query: string, limit = 8, chatId?: string): Promise<(SearchHit & { inProject?: boolean })[]> {
    // In a project chat, the project's own files come first, then the rest of the workspace.
    const project = chatId ? this.projects.get(this.#projectIdOf(chatId)) : null;
    if (!project) return this.docs.search(query, limit);
    const mine = (await this.docs.search(query, limit, `${this.projects.folder(project)}/`)).map((h) => ({ ...h, inProject: true }));
    const seen = new Set(mine.map((h) => h.path));
    const rest = (await this.docs.search(query, limit + mine.length)).filter((h) => !seen.has(h.path));
    return [...mine, ...rest].slice(0, limit);
  }

  // ---- Search over past conversations (chat-index.ts) -----------------------------------------

  #chatIndex?: ChatIndex;
  get chatIndex(): ChatIndex {
    this.#chatIndex ??= new ChatIndex(
      this.sql.bind(this) as never,
      async (id) => (this.hasSubAgent(Chat, id) ? (await this.subAgent(Chat, id)).searchableText() : null),
      this.vectors,
    );
    return this.#chatIndex;
  }

  // ---- Search by meaning (vectors.ts): chats and files, embedded in the background -----------

  #vectors?: VectorIndex;
  get vectors(): VectorIndex {
    // Without Workers AI (the e2e instance), search is by words only.
    this.#vectors ??= new VectorIndex(
      this.sql.bind(this) as never,
      this.env.AI
        ? workersAiEmbedder(this.env.AI, (inputTokens) => {
            void recordWorkersAi(this.env, { userId: this.name, agent: "search-index", model: EMBEDDING_MODEL, units: { inputTokens } });
          })
        : null,
    );
    return this.#vectors;
  }

  /** Soon, bring both indexes up to date and embed what's new. One pending run at a time. */
  #queueSearchIndex(delaySeconds = 30) {
    if (!this.vectors.enabled) return;
    void this.schedule(delaySeconds, "indexForSearch", undefined, { idempotent: true }).catch((err) => console.warn("[search] schedule", String(err)));
  }

  /** Scheduled: copy changed chats and files into the indexes, then embed a batch; repeat while work is left. */
  async indexForSearch(): Promise<void> {
    try {
      await this.chatIndex.sync();
      await this.docs.refresh();
      const left = await this.vectors.embedPending();
      if (left > 0) this.#queueSearchIndex(5);
    } catch (err) {
      // Embedding failed (quota, model down): words still work; try again later.
      console.warn("[search] indexing failed", String(err));
      this.#queueSearchIndex(15 * 60);
    }
  }

  /** RPC for a chat's search_chats tool. The asking chat is left out, unless the model sees only a summary of it. */
  async searchChats(query: string, limit = 8, fromChat?: string, summarised = false): Promise<(ChatHit & { day: string })[]> {
    const hits = await this.chatIndex.search(String(query ?? "").slice(0, 500), Math.min(Math.max(1, limit), 20), summarised ? { ownChat: fromChat } : { skipChat: fromChat });
    const tz = await this.ownerTimezone();
    return hits.map((h) => ({ ...h, day: dayLabel(h.at, tz) }));
  }

  /** RPC for read_chat: a stretch of a past conversation, as text. */
  async readChat(chatId: string, around: string | null): Promise<string> {
    const meta = this.sql<{ title: string }>`SELECT title FROM chat_meta WHERE id = ${chatId}`[0];
    if (!meta || !this.hasSubAgent(Chat, chatId)) return "There is no chat with that id. Use the chat_id from search_chats.";
    const messages = await (await this.subAgent(Chat, chatId)).searchableText();
    if (!messages.length) return `"${meta.title}" has no messages.`;
    const x = chatExcerpt(messages, around);
    const where = around && !x.found ? " (that message is no longer in the chat; showing its end)" : "";
    return `Chat "${meta.title}", messages ${x.from + 1}–${x.to} of ${x.total}${where}:\n\n${x.lines.join("\n\n")}`;
  }

  /** The sidebar's message search. Same index as search_chats. */
  @callable()
  async searchMessages(query: string): Promise<(ChatHit & { day: string })[]> {
    return this.searchChats(query, 20);
  }

  // ---- Speech to text: the web chat's mic button -------------------------------------------------

  /** Turns recorded speech into text. Tests swap this for a fake. */
  transcriber: ((audio: Uint8Array) => Promise<string>) | null = null;

  // ---- Images: the generate_image tool ---------------------------------------------------------

  /** Makes a picture from a prompt. Tests swap this for a fake. */
  imageMaker: ((prompt: string) => Promise<Uint8Array>) | null = null;

  async generateImage(input: { prompt: string; name: string | null; fromChat: string; telegramThread: string | null }): Promise<{ path: string; sentTo?: string; sendError?: string }> {
    return this.media.generateImage(input);
  }

  // ---- Helpers: short-lived agents for a chat's delegate tool -------------------------------

  static readonly MAX_HELPERS = 4;
  static readonly HELPER_TIMEOUT_MS = 5 * 60_000;
  #helpers = new Set<string>();

  /**
   * RPC from a chat's `delegate` tool: run one task in a fresh Helper and return its answer as
   * text for the model. At most MAX_HELPERS run at once; each gets HELPER_TIMEOUT_MS. The helper
   * is deleted afterwards (its usage stays in the ledger under its id).
   */
  async runHelper(id: string, task: string, fromChat: string): Promise<string> {
    if (!/^helper-[a-z0-9]{6,32}$/.test(id)) throw new Error("Bad helper id");
    if (this.#helpers.size >= Hub.MAX_HELPERS) {
      return `Not started: ${Hub.MAX_HELPERS} helpers are already working. Wait for them, or do this part yourself.`;
    }
    this.#helpers.add(id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const helper = await this.subAgent(Helper, id);
      const timeout = new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), Hub.HELPER_TIMEOUT_MS)));
      const r = await Promise.race([helper.runTask(task), timeout]);
      if (r === "timeout") {
        await helper.stopTurns();
        return `The helper ran out of time (${Hub.HELPER_TIMEOUT_MS / 60_000} minutes) and was stopped. Split the task smaller or do it yourself.`;
      }
      if (r.status === "completed") return r.text || "The helper finished without an answer.";
      if (r.status === "aborted") return "The helper was stopped before it finished.";
      return `The helper failed: ${r.error ?? r.status}`;
    } catch (err) {
      console.warn("[helper] failed", JSON.stringify({ id, fromChat, error: String(err).slice(0, 300) }));
      return `The helper failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.#helpers.delete(id);
      await this.deleteSubAgent(Helper, id).catch(() => {});
    }
  }

  /** The chat was stopped: stop its helper too (it is deleted when runHelper returns). */
  async stopHelper(id: string): Promise<void> {
    if (!this.#helpers.has(id) || !this.hasSubAgent(Helper, id)) return;
    await (await this.subAgent(Helper, id)).stopTurns();
  }

  // ---- Other apps: the OpenAI-compatible API and the MCP server's ask tool (src/api) ---------

  static readonly MAX_CALLERS = 4;
  static readonly CALLER_TIMEOUT_MS = 5 * 60_000;
  #callers = new Set<string>();

  /**
   * Answer a conversation sent by another app, in a fresh Caller that is deleted afterwards (its
   * usage stays in the ledger under its id). At most MAX_CALLERS at once, CALLER_TIMEOUT_MS each.
   */
  async apiAsk(app: string, turns: { role: "user" | "assistant"; text: string }[]): Promise<{ ok: boolean; text: string; busy?: boolean; usage?: TokenCount }> {
    if (this.#callers.size >= Hub.MAX_CALLERS) {
      return { ok: false, busy: true, text: `${Hub.MAX_CALLERS} requests from other apps are already running. Try again in a minute.` };
    }
    const id = `api-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    this.#callers.add(id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const caller = await this.subAgent(Caller, id);
      const timeout = new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), Hub.CALLER_TIMEOUT_MS)));
      const r = await Promise.race([caller.answer(app, turns), timeout]);
      if (r === "timeout") {
        await caller.stopTurns();
        return { ok: false, text: `No answer within ${Hub.CALLER_TIMEOUT_MS / 60_000} minutes, so it was stopped. Ask for something smaller.` };
      }
      if (r.status === "completed") return { ok: true, text: r.text || "(No answer.)", usage: r.usage };
      return { ok: false, text: `It failed: ${r.error ?? r.status}` };
    } catch (err) {
      console.warn("[api] ask failed", JSON.stringify({ id, error: String(err).slice(0, 300) }));
      return { ok: false, text: `It failed: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.#callers.delete(id);
      await this.deleteSubAgent(Caller, id).catch(() => {});
    }
  }

  /** read_file for other apps: workspace text, or the text of a stored document. */
  async apiReadFile(path: string): Promise<string> {
    const text = await this.files.readText(workspacePath(path));
    if (!text.startsWith("#nuxpilot-r2")) return text;
    const opened = await this.openStoredFile(path);
    if ("error" in opened) return opened.error;
    return opened.text ?? `${opened.path} is a ${opened.mediaType} file (${opened.size} bytes) with no text to show.`;
  }

  // ---- Files for run_code (run-code.ts checks the paths are inside /workspace) ---------------

  async codeReadFile(path: string): Promise<string> {
    return this.files.readText(workspacePath(path));
  }

  async codeWriteFile(path: string, content: string): Promise<void> {
    await this.files.write(workspacePath(path), content);
  }

  async codeListFiles(dir: string): Promise<{ name: string; type: "file" | "dir"; size: number }[]> {
    return (await this.files.readdir(workspacePath(dir))).map((e) => ({ name: e.name, type: e.isDirectory ? "dir" : "file", size: e.size }));
  }

  /** The Files page search box. Same index the chats' search_files tool uses. */
  @callable()
  async searchFiles(query: string) {
    return this.docs.search(String(query ?? "").slice(0, 500), 20);
  }

  /** RPC from a chat's `browser` tool: run the model's CDP code in that chat's tab. */
  async runBrowser(chatId: string, code: string): Promise<BrowserToolOutput> {
    this.#browserOptions.guardrails = guardrailsFor(this.#browserSitesSetting());
    let t = this.#browserTools.get(chatId);
    if (!t) {
      t = browserTool({ browser: this.browser, loader: this.env.LOADER, scope: `chat:${chatId}`, timeoutMs: 90_000 });
      this.#browserTools.set(chatId, t);
    }
    return t.execute({ code }, {});
  }

  /**
   * Live View links into the browser's tabs, so the owner can watch or take over (to sign in,
   * say). They are short-lived bearer links: they go to the owner's page only, never to a model.
   */
  @callable()
  async browserLiveView() {
    const view = await this.browser.liveView();
    if (!view) return { open: false as const, tabs: [] };
    return {
      open: true as const,
      expiresInMs: view.expiresInMs,
      tabs: view.targets.filter((t) => !t.type || t.type === "page").map((t) => ({ url: t.url, pageUrl: t.pageUrl ?? "", title: t.title ?? "" })),
    };
  }

  #browserSitesSetting(): BrowserSites {
    try {
      const raw = this.settings().browser_sites;
      if (!raw) return DEFAULT_BROWSER_SITES;
      const s = cleanBrowserSites(JSON.parse(raw));
      return "error" in s ? DEFAULT_BROWSER_SITES : s;
    } catch {
      return DEFAULT_BROWSER_SITES;
    }
  }

  /** Which sites the browser may open. */
  @callable()
  async browserSites(): Promise<BrowserSites> {
    return this.#browserSitesSetting();
  }

  /** Save the site limits. The open browser closes, so the next call starts one with the new limits. */
  @callable()
  async setBrowserSites(input: unknown): Promise<BrowserSites> {
    const s = cleanBrowserSites(input);
    if ("error" in s) throw new Error(s.error);
    this.#setSetting("browser_sites", JSON.stringify(s));
    this.#browserOptions.guardrails = guardrailsFor(s);
    await this.browser.close().catch(() => {});
    return s;
  }

  /** Close the browser (and every chat's tab). The next browser call starts a fresh one. */
  @callable()
  async closeBrowser() {
    return this.browser.close();
  }

  @callable()
  async indexStats() {
    // Files deleted since the last indexing, here or by a chat, must not be counted.
    await this.docs.prune();
    return { ...this.docs.stats(), meaning: this.vectors.stats() };
  }

  @callable()
  async reindexDocuments() {
    const result = await this.docs.refresh(true);
    this.#queueSearchIndex(1);
    return { changed: result.indexed, removed: result.removed, files: result.files, ...this.docs.stats(), meaning: this.vectors.stats() };
  }

  // ---- HTTP: shared workspace files ---------------------------------------------------------

  override async onRequest(request: Request): Promise<Response> {
    // /agents/hub/<userId>/files?path=...
    // The /agents/hub prefix is what the web app signs people in for; never serve these on any other path.
    const [, root, agent, , route] = new URL(request.url).pathname.split("/");
    if (root !== "agents" || agent !== "hub") return super.onRequest(request);
    if (route === "files") return handleFiles(this.files, request, () => this.#sweepSoon());
    // /agents/hub/<userId>/blob?chat=... (upload) or ?key=... (view): images attached in chats
    if (route === "blob") return this.media.chatImageResponse(request, new URL(request.url));
    if (route === "export" && request.method === "GET") return this.backup.exportResponse(new URL(request.url));
    // /agents/hub/<userId>/transcribe  body = recorded audio → { text }: the web chat's mic
    if (route === "transcribe" && request.method === "POST") return this.media.transcribeResponse(request);
    if (route === "import" && request.method === "POST") return this.backup.importResponse(request);
    // /agents/hub/<userId>/download?kind=file|chat|project&ref=...&format=md|html|pdf|docx
    if (route === "download" && request.method === "GET") return this.documents.downloadResponse(new URL(request.url));
    return super.onRequest(request);
  }

  // ---- Web search ---------------------------------------------------------------------------

  /** Asks the free search sources and Firecrawl. Tests swap this for a fake. */
  searchFetch: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init);
  /** Tests swap Cloudflare's search for a fake. */
  fullSearch: ((query: string, limit: number) => Promise<WebSearchResponse>) | null = null;

  /** RPC for chats, tasks, research and helpers (web-search/tool.ts). */
  async webSearch(query: string, limit: number): Promise<WebSearchResponse> {
    return this.webSearches.webSearch(query, limit);
  }

  /** The three levels, and which one is in use, for the settings pages. */
  @callable()
  async webSearchStatus(check = false): Promise<WebSearchStatus> {
    return this.webSearches.webSearchStatus(check === true);
  }

  @callable()
  async connectFirecrawl(origin: string): Promise<string> {
    return this.webSearches.connectFirecrawl(origin);
  }

  @callable()
  async finishFirecrawl(back: { state: string; code?: string }): Promise<void> {
    return this.webSearches.finishFirecrawl(back);
  }

  @callable()
  async disconnectFirecrawl(): Promise<boolean> {
    return this.webSearches.disconnectFirecrawl();
  }

  // ---- The owner's ChatGPT plan ---------------------------------------------------------------

  /** Asks OpenAI. Tests swap this for a fake. */
  chatGptFetch: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init);
  #chatGpt?: ChatGptSignIn;
  get chatGpt(): ChatGptSignIn {
    return (this.#chatGpt ??= new ChatGptSignIn(sealedStore(this.ctx, this.env, this.name, "chatgpt"), (url, init) => this.chatGptFetch(url, init)));
  }

  /** RPC for the engine's own models only. Not callable: a browser never gets the token. */
  async chatGptAccess(refused?: string): Promise<string> {
    return this.chatGpt.access(refused);
  }

  @callable()
  async chatGptStatus(): Promise<ChatGptStatus> {
    return this.chatGpt.status();
  }

  @callable()
  async connectChatGpt(other = false): Promise<string> {
    return this.chatGpt.start(other === true);
  }

  @callable()
  async finishChatGpt(address: string): Promise<ChatGptStatus> {
    return this.chatGpt.finish(String(address));
  }

  @callable()
  async chatGptModels(): Promise<VendorModel[]> {
    return this.chatGpt.models();
  }

  @callable()
  async disconnectChatGpt(): Promise<boolean> {
    return this.chatGpt.disconnect();
  }

  // ---- Connectors (MCP) ------------------------------------------------------------------------

  @callable()
  async listServers(): Promise<McpServerView[]> {
    const state = this.getMcpServers();
    const policies = this.#policies();
    const signIns = new Map<string, boolean>();
    for (const [id, s] of Object.entries(state.servers)) if (s.error) signIns.set(id, await this.#hasSignIn(id));
    return Object.entries(state.servers).map(([id, s]) => ({
      id,
      name: s.name,
      url: s.server_url,
      state: s.state,
      authUrl: s.auth_url,
      error: s.error ? connectorError(s.error, signIns.get(id)) : s.error,
      policy: policies.get(id) ?? "auto",
      tools: state.tools
        .filter((t) => t.serverId === id)
        .map((t) => ({ name: t.name, description: t.description, readOnly: Boolean(t.annotations?.readOnlyHint) })),
    }));
  }

  /** Whether a connector has a key or a sign-in to send. */
  async #hasSignIn(id: string): Promise<boolean> {
    const stored = await this.ctx.storage.list({ prefix: `/${this.name}/${id}/` });
    return [...stored.keys()].some((k) => k.endsWith("/token"));
  }

  /** `keyHeader`: the header the key goes in, for services that don't take `Authorization: Bearer`. */
  @callable()
  async addServer(input: { name: string; url: string; bearerToken?: string; keyHeader?: string }) {
    const name = input.name.trim().slice(0, 40);
    const url = new URL(input.url.trim());
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      throw new Error("Connector URLs must use https");
    }
    if (!name) throw new Error("Name is required");
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || `connector-${crypto.randomUUID().slice(0, 8)}`;
    const key = input.bearerToken?.trim() || null;
    const header = checkKeyHeader(input.keyHeader, key);
    // The key goes into sealed storage first (the connection reads it from there), never
    // into the SDK's server table. Adding again without one clears an old one.
    const provider = this.createMcpOAuthProvider("https://unused.invalid/callback") as ConnectorAuthProvider;
    await provider.saveBearer(id, key, header);
    const result = await this.addMcpServer(name, url.toString(), { id }).catch(async (err) => {
      throw new Error(connectorError(err instanceof Error ? err.message : String(err), await this.#hasSignIn(id)));
    });
    void this.invalidateProfiles();
    // The host only: some connector addresses hold a key.
    await this.audit("connector.added", id, { name, host: url.host });
    return result;
  }

  @callable()
  async removeServer(id: string) {
    await this.removeMcpServer(id);
    this.sql`DELETE FROM mcp_policy WHERE server_id = ${id}`;
    void this.invalidateProfiles();
    await this.audit("connector.removed", id);
  }

  @callable()
  async reconnectServer(id: string) {
    return this.reconnectMcpServer(id).catch(async (err) => {
      throw new Error(connectorError(err instanceof Error ? err.message : String(err), await this.#hasSignIn(id)));
    });
  }

  @callable()
  async setServerPolicy(id: string, policy: ApprovalPolicy) {
    if (!["auto", "always", "never"].includes(policy)) throw new Error("Invalid policy");
    this.sql`INSERT INTO mcp_policy (server_id, policy) VALUES (${id}, ${policy})
             ON CONFLICT(server_id) DO UPDATE SET policy = excluded.policy`;
    void this.invalidateProfiles();
    await this.audit("connector.approval", id, { policy });
  }

  /** RPC for chats: tool catalogue of every ready server. */
  async listMcpTools(): Promise<McpToolDescriptor[]> {
    await this.mcp.waitForConnections({ timeout: 5_000 });
    const state = this.getMcpServers();
    const policies = this.#policies();
    return state.tools
      .filter((t) => state.servers[t.serverId]?.state === "ready")
      .map((t) => ({
        serverId: t.serverId,
        serverName: state.servers[t.serverId]?.name ?? t.serverId,
        name: t.name,
        description: t.description,
        inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
        readOnly: Boolean(t.annotations?.readOnlyHint),
        policy: policies.get(t.serverId) ?? "auto",
      }));
  }

  /** RPC for chats: run one MCP tool. Errors that need the owner (re-auth) come back as text. */
  async callMcpTool(serverId: string, name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    try {
      const result = await this.mcp.callTool({ serverId, name, arguments: args });
      return { isError: Boolean(result.isError), text: contentToText(result.content ?? result.structuredContent) };
    } catch (err) {
      const authUrl = (err as { authUrl?: string }).authUrl;
      return {
        isError: true,
        text: authUrl
          ? "This connector needs to be authorized again. Ask the owner to open Settings → Connectors and authorize it."
          : err instanceof Error ? err.message : String(err),
      };
    }
  }

  #policies() {
    return new Map(
      this.sql<{ server_id: string; policy: ApprovalPolicy }>`SELECT server_id, policy FROM mcp_policy`.map((r) => [r.server_id, r.policy]),
    );
  }

  // ---- Agent-to-agent only (not @callable: a browser must not forge sidebar entries) --------

  /** `preview` is the start of the message as written; the chat list shows it as plain text. Returns whether the chat still wants a model-written title. */
  async recordChatTurn(id: string, info: { preview: string; firstUserText: string }): Promise<{ wantTitle: boolean }> {
    const now = Date.now();
    // Upsert: a chat created before chat_meta existed (the main chat on older installs) has no row yet.
    const main = id === MAIN_CHAT_ID;
    this.sql`INSERT INTO chat_meta (id, title, created_at, updated_at, titled, preview)
             VALUES (${id}, ${main ? "Main" : "Chat"}, ${now}, ${now}, ${main ? 2 : 0}, ${info.preview.slice(0, 500) || null})
             ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, preview = excluded.preview, archived_at = NULL`;
    if (info.firstUserText) {
      this.sql`UPDATE chat_meta SET title = ${titleFrom(info.firstUserText)}, titled = 1 WHERE id = ${id} AND titled = 0`;
    }
    this.refresh();
    const [row] = this.sql<{ titled: number }>`SELECT titled FROM chat_meta WHERE id = ${id}`;
    this.#queueSearchIndex();
    return { wantTitle: id !== MAIN_CHAT_ID && row?.titled === 1 };
  }

  /** A chat's messages were deleted: drop what the hub copied from them. */
  async chatCleared(id: string) {
    this.sql`UPDATE chat_meta SET preview = NULL WHERE id = ${id}`;
    this.chatIndex.forget(id);
    this.refresh();
  }

  /** A model-written title. Never replaces one the owner set. Null keeps the placeholder for good. */
  async setGeneratedTitle(id: string, title: string | null) {
    if (title) this.sql`UPDATE chat_meta SET title = ${title}, titled = 2 WHERE id = ${id} AND titled < 2`;
    else this.sql`UPDATE chat_meta SET titled = 2 WHERE id = ${id} AND titled < 2`;
    this.refresh();
  }

  /** Settings or connectors changed: drop every chat's cached model profile and tool list. */
  async invalidateProfiles() {
    for (const entry of this.listSubAgents(Chat)) {
      // One chat that won't wake must not keep the others on old settings; its cache expires in seconds.
      try {
        await (await this.subAgent(Chat, entry.name)).invalidateProfile();
      } catch (err) {
        console.warn("[settings] a chat kept its cached model for now", entry.name, String(err));
      }
    }
  }

  // ---- Routing gate -------------------------------------------------------------------------

  override async onBeforeSubAgent(
    _req: Request,
    { className, name }: { className: string; name: string },
  ): Promise<Request | Response | void> {
    if (className === "Chat" && name === MAIN_CHAT_ID) await this.ensureMain();
    if (!this.hasSubAgent(className, name)) return new Response("Chat not found", { status: 404 });
  }

  /**
   * Connector OAuth tokens and client information are sealed with the credentials key
   * (`mcp-sealed-storage.ts`); the rest of the SDK's OAuth flow is unchanged.
   */
  override createMcpOAuthProvider(callbackUrl: string): AgentMcpOAuthProvider {
    return new ConnectorAuthProvider(new SealedOAuthStorage(this.ctx.storage, this.env, this.name), this.name, callbackUrl);
  }

  /**
   * Connectors added before bearer tokens were sealed kept the token as a plain header in the
   * SDK's server table: move each into sealed storage and take it out of the table. The open
   * connection keeps working; from the next start the token comes from sealed storage.
   */
  async sealConnectorBearers(): Promise<number> {
    const table = this.sql<{ name: string }>`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cf_agents_mcp_servers'`;
    if (!table.length) return 0;
    let moved = 0;
    for (const row of this.sql<{ id: string; server_options: string | null }>`SELECT id, server_options FROM cf_agents_mcp_servers`) {
      const out = withoutBearer(row.server_options);
      if (!out) continue;
      const provider = this.createMcpOAuthProvider("https://unused.invalid/callback") as ConnectorAuthProvider;
      await provider.saveBearer(row.id, out.token);
      this.sql`UPDATE cf_agents_mcp_servers SET server_options = ${out.json} WHERE id = ${row.id}`;
      moved++;
    }
    return moved;
  }

  // ---- Channels -----------------------------------------------------------------------------
  /** Last read assistant name, for synchronous callers (getMessengers). */
  assistantLabel = DEFAULT_ASSISTANT_NAME;

  /** What the owner calls their assistant (Settings → Personalise; "Pilot" by default). */
  async assistantName(): Promise<string> {
    this.assistantLabel = await getAssistantName(createDb(this.env.DB), this.name);
    return this.assistantLabel;
  }

  override async configureChannels() {
    await this.channelStore.openChannels();
    // getMessengers() is synchronous, so the bot name it uses is read here.
    await this.assistantName().catch((err) => console.warn("[channels] assistant name", err));
    return {};
  }

  getMessengers(): ReturnType<Think<Env>["getMessengers"]> {
    return this.mounts.getMessengers();
  }

  async messengerHandshake(url: string): Promise<Response> {
    return this.channelStore.messengerHandshake(url);
  }

  // ---- Chat commands from messaging apps (see channels/commands.ts) ---------------------------

  async runMessengerCommand(name: CommandName, platform: string): Promise<string> {
    return this.commands.runMessengerCommand(name, platform);
  }

  /** From the command desk: answer a command and whatever waited together with it. */
  async answerMessengerBurst(event: MessengerEvent, callback: StreamCallback): Promise<void> {
    return this.commands.answerBurst(event, callback);
  }

  async stopMain(): Promise<boolean> {
    return this.commands.stopMain();
  }

  /** From Main as a messenger request starts there. False: the owner sent /stop first. */
  async messengerRequestStarting(platform: string, ids: string[]): Promise<boolean> {
    return this.commands.requestStarting(platform, ids);
  }

  async startFreshMain(from: string): Promise<string> {
    return this.commands.startFreshMain(from);
  }

  async stopEarly(platform: string, body: string, headers: Record<string, string>): Promise<void> {
    return this.commands.stopEarly(platform, body, headers);
  }

  async telegramEarly(body: string, secretHeader: string | null): Promise<void> {
    return this.commands.telegramEarly(body, secretHeader);
  }

  // ---- Connector approvals from Telegram (buttons) ----------------------------------------------

  async parkApproval(call: { chatId: string; threadId: string; serverId: string; serverName: string; tool: string; args: Record<string, unknown> }): Promise<string> {
    return this.approvals.parkApproval(call);
  }

  async decideApproval(id: string, approved: boolean): Promise<{ toast: string }> {
    return this.approvals.decideApproval(id, approved);
  }

  async continueApproval(input: { id: string }): Promise<void> {
    return this.approvals.continueApproval(input);
  }

  // ---- Channel health: does each platform reach us, and do our sends reach it? -------------

  async noteWebhook(id: string, status: number) {
    return this.channelStore.noteWebhook(id, status);
  }

  /**
   * Where a messenger event goes. A direct message from an account linked to this user joins the
   * main chat (shared with the web app and every other channel). Everyone else reaches the
   * pairing gate, which never calls a model.
   */
  async resolveConversation(event: MessengerEvent): Promise<MessengerConversationTarget> {
    const platform = event.messengerId;
    // Think's events keep the sender only under `message.author`; the top-level one is optional.
    const author = event.author ?? event.message?.author;
    const senderId = author?.userId;
    // Only requests for Main are waited for (see MessengerCommands.stopMain).
    const elsewhere = () => void this.commands.requestStarting(platform, messageIds(event));
    const gate = (who: string) => {
      elsewhere();
      return { target: "subagent" as const, agentClass: PairingGate, name: `gate:${platform}:${who}` };
    };
    if (!event.thread.isDirectMessage) return gate(`group:${event.thread.id}`);
    if (!senderId || author?.isBot === true) return gate(senderId ?? "unknown");
    const identity = await findIdentity(this.env, platform, senderId);
    if (!identity || identity.userId !== this.name) return gate(senderId);
    await touchIdentity(this.env, identity.id, event.thread.id);
    await this.ensureMain();
    // Only this sender was checked. Messages by anyone else that waited in the same thread are left
    // out, by the command desk: Main would get them all as the owner's words.
    const mixed = burstMessages(event).some((m) => m.author?.userId !== senderId);
    // A bare command (/new, /status, ...) is answered without a model turn. One among messages that
    // waited together takes them all to the desk, which hands the questions to Main.
    const waited = ownBurst(event);
    if (mixed) this.commands.requestStarting(platform, burstMessages(event).filter((m) => !waited.includes(m)).map((m) => m.id));
    if (mixed || waited.some((m) => parseCommand(m.text))) {
      const { steps, dropped } = burstSteps(waited);
      const notForMain = [...dropped, ...steps.filter((s) => s.command).flatMap((s) => s.messages)];
      this.commands.requestStarting(platform, notForMain.map((m) => m.id));
      return { target: "subagent" as const, agentClass: CommandDesk, name: `commands:${platform}` };
    }
    return { target: "subagent" as const, agentClass: Chat, name: MAIN_CHAT_ID };
  }

  @callable()
  async channelsOverview(): Promise<ChannelsOverview> {
    return this.channelSetup.channelsOverview();
  }

  /** RPC for the pairing gate: the name behind a Messenger account's number. */
  async accountName(platform: string, id: string): Promise<string | null> {
    return this.channelSetup.accountName(platform, id);
  }

  @callable()
  async connectSlack(botToken: string, signingSecret: string): Promise<{ account: string }> {
    return this.channelSetup.connectSlack(botToken, signingSecret);
  }

  @callable()
  async connectDiscord(botToken: string, origin: string): Promise<{ account: string; endpoint: "pending" | "skipped"; note?: string }> {
    return this.channelSetup.connectDiscord(botToken, origin);
  }

  async setDiscordEndpoint(payload: { url: string }): Promise<void> {
    return this.channelSetup.setDiscordEndpoint(payload);
  }

  @callable()
  async setDiscordMode(mode: string): Promise<ChannelsOverview["discord"]> {
    return this.channelSetup.setDiscordMode(mode);
  }

  @callable()
  async connectTelegram(token: string, origin: string): Promise<{ username: string; webhook: "set" | "skipped"; note?: string }> {
    return this.channelSetup.connectTelegram(token, origin);
  }

  /** Outbound calls made while connecting WhatsApp, Messenger or X. Tests swap in fake APIs. */
  channelFetch: SetupFetch = (url, init) => fetch(url, init);

  @callable()
  async connectChannel(id: string, fields: Record<string, string>, origin?: string): Promise<{ account: string; verifyToken: string | null } & WebhookSetup> {
    return this.channelSetup.connectChannel(id, fields, origin);
  }

  @callable()
  async disconnectChannel(id: string): Promise<void> {
    return this.channelSetup.disconnectChannel(id);
  }

  @callable()
  async approvePairing(code: string): Promise<{ platform: string; label: string; display: string | null }> {
    return this.channelSetup.approvePairing(code);
  }

  @callable()
  async unlinkIdentity(id: string): Promise<boolean> {
    return this.channelSetup.unlinkIdentity(id);
  }

  // ---- Push notifications (installed app or browser) ----------------------------------------

  @callable()
  async pushPublicKey(): Promise<string> {
    return this.push.pushPublicKey();
  }

  @callable()
  async savePushSubscription(subscription: unknown, label: string): Promise<PushDevice[]> {
    return this.push.savePushSubscription(subscription, label);
  }

  @callable()
  async removePushSubscription(endpointOrId: string): Promise<PushDevice[]> {
    return this.push.removePushSubscription(endpointOrId);
  }

  @callable()
  async listPushDevices(): Promise<PushDevice[]> {
    return this.push.listPushDevices();
  }

  @callable()
  async sendTestPush(): Promise<{ sent: number; devices: PushDevice[] }> {
    return this.push.sendTestPush();
  }

  /** Tests swap this for a fake push service. */
  pushFetch: ((url: string, init?: RequestInit) => Promise<Response>) | null = null;

  // ---- Messages Pilot starts ----------------------------------------------------------------

  async notifyOwner(text: string, opts: NoticeOptions = {}): Promise<NoticeResult> {
    return this.notices.notifyOwner(text, opts);
  }

  // ---- Voice replies (Telegram) ----------------------------------------------------------------

  @callable()
  async setVoiceReplies(mode: string, voice: string): Promise<VoiceSettings> {
    return this.voiceReplies.setVoiceReplies(mode, voice);
  }

  async maybeVoiceReply(input: { threadId: string; userText: string; replyText: string }): Promise<void> {
    return this.voiceReplies.maybeVoiceReply(input);
  }

  @callable()
  async sendVoiceSample(voice: string): Promise<void> {
    return this.voiceReplies.sendVoiceSample(voice);
  }

  @callable()
  async setNoticePreference(preference: string): Promise<void> {
    return this.notices.setNoticePreference(preference);
  }

  @callable()
  async sendTestNotice(): Promise<NoticeResult> {
    return this.notices.sendTestNotice();
  }

  async mainChat() {
    await this.ensureMain();
    return this.subAgent(Chat, MAIN_CHAT_ID);
  }

  // ---- Timezone ---------------------------------------------------------------------------

  settings(): Record<string, string> {
    this.sql`CREATE TABLE IF NOT EXISTS hub_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
    const rows = this.sql<{ key: string; value: string }>`SELECT key, value FROM hub_settings`;
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  #setSetting(key: string, value: string) {
    this.settings();
    this.sql`INSERT INTO hub_settings (key, value) VALUES (${key}, ${value}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
  }

  /** For the hub's services. */
  saveSetting(key: string, value: string) {
    this.#setSetting(key, value);
  }

  /** The owner's IANA timezone: set in Settings, or taken from their browser the first time. UTC until then. */
  @callable()
  async ownerTimezone(): Promise<string> {
    return this.settings().timezone ?? "UTC";
  }

  getDefaultTimezone() {
    return this.settings().timezone ?? "UTC";
  }

  /**
   * `fromBrowser`: the web app reports the browser's zone on load; it is only used while none
   * is set, so a choice made in Settings sticks.
   */
  @callable()
  async setTimezone(tz: string, fromBrowser = false): Promise<string> {
    if (!validTimezone(tz)) throw new Error(`"${tz}" isn't a timezone.`);
    const current = this.settings().timezone;
    if (fromBrowser && current) return current;
    this.#setSetting("timezone", tz);
    // Nightly reflection runs at 03:00 in the owner's zone.
    await this.internal_reconcileScheduledTasks();
    return tz;
  }

  // ---- Scheduled reminders and tasks ---------------------------------------------------------

  #tasksStore?: TaskStore;
  get taskStore(): TaskStore {
    this.#tasksStore ??= new TaskStore(this.sql.bind(this) as never);
    return this.#tasksStore;
  }

  /** Think keeps one pending occurrence armed for each enabled recurring task. */
  getScheduledTasks(): ThinkScheduledTasks {
    return Object.fromEntries([
      // What Pilot Learned: one reflection a night, in the owner's timezone.
      [
        "reflection",
        {
          schedule: "every day at 03:00" as never,
          timezone: this.getDefaultTimezone(),
          handler: async () => {
            await this.startReflection("nightly");
          },
        },
      ],
      ...this.taskStore.recurring().map((t) => [
        `task_${t.id}`,
        {
          schedule: t.repeat as never,
          ...(t.repeat!.includes(" at ") ? { timezone: t.timezone } : {}),
          handler: async (ctx: { idempotencyKey: string }) => this.runTask(t.id, ctx.idempotencyKey),
        },
      ]),
    ]) as ThinkScheduledTasks;
  }

  @callable()
  async listTasks(): Promise<TaskView[]> {
    return this.taskRuns.listTasks();
  }

  @callable()
  async createTask(input: TaskInput): Promise<TaskView> {
    return this.taskRuns.createTask(input);
  }

  @callable()
  async updateTask(id: string, input: TaskInput): Promise<TaskView> {
    return this.taskRuns.updateTask(id, input);
  }

  @callable()
  async setTaskEnabled(id: string, enabled: boolean): Promise<TaskView> {
    return this.taskRuns.setTaskEnabled(id, enabled);
  }

  @callable()
  async deleteTask(id: string): Promise<boolean> {
    return this.taskRuns.deleteTask(id);
  }

  @callable()
  async runTaskNow(id: string): Promise<void> {
    return this.taskRuns.runTaskNow(id);
  }

  async runTaskCallback(payload: { id: string; key: string }) {
    return this.taskRuns.runTaskCallback(payload);
  }

  async runTask(id: string, key: string): Promise<void> {
    return this.taskRuns.runTask(id, key);
  }

  async finishTask(id: string, status: "ok" | "error", result: string): Promise<void> {
    return this.taskRuns.finishTask(id, status, result);
  }

  // ---- Deep research ------------------------------------------------------------------------

  #researchStore?: ResearchStore;
  get researchStore(): ResearchStore {
    this.#researchStore ??= new ResearchStore(this.sql.bind(this) as never);
    return this.#researchStore;
  }

  @callable()
  async startResearch(question: string, deliverTo: string | null = null, projectId: string | null = null, chatId: string | null = null): Promise<ResearchView & { folder: string }> {
    return this.researchRuns.startResearch(question, deliverTo, projectId, chatId);
  }

  @callable()
  async listResearch(): Promise<ResearchView[]> {
    return this.researchRuns.listResearch();
  }

  @callable()
  async stopResearch(id: string): Promise<void> {
    return this.researchRuns.stopResearch(id);
  }

  @callable()
  async deleteResearch(id: string): Promise<boolean> {
    return this.researchRuns.deleteResearch(id);
  }

  async priorReports(jobId: string): Promise<PriorReport[]> {
    return this.researchRuns.priorReports(jobId);
  }

  async researchProgress(id: string, progress: ResearchProgress): Promise<void> {
    return this.researchRuns.researchProgress(id, progress);
  }

  async finishResearch(id: string, outcome: { ok: true; result: ResearchResult } | { ok: false; error: string }): Promise<void> {
    return this.researchRuns.finishResearch(id, outcome);
  }

  // ---- Skill Forge --------------------------------------------------------------------------

  #skillStore?: SkillStore;
  get skillStore(): SkillStore {
    this.#skillStore ??= new SkillStore(this.sql.bind(this) as never);
    return this.#skillStore;
  }

  async proposeSkill(input: SkillDraft, note: string | null): Promise<{ name: string; version: number; report: TestReport | null }> {
    return this.forge.proposeSkill(input, note);
  }

  @callable()
  async importSkill(markdown: string, fallbackName?: string): Promise<VersionDetail> {
    return this.forge.importSkill(markdown, fallbackName);
  }

  // ---- Learning a skill from a page, a PDF or a GitHub repository (learn_skill) ----------------

  /** Writes a SKILL.md from a prompt (DRAFT_SYSTEM). Tests swap this for a fake. */
  skillDrafter: ((prompt: string) => Promise<string>) | null = null;
  /** Fetches learn_skill sources. Tests swap this for a fake. */
  learnFetch: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init);

  async learnSkill(source: string, focus: string | null, fromChat: string, name: string | null = null): Promise<{ name: string; version: number; from: string; imported: boolean; skipped: string[] }> {
    return this.skillLearning.learnSkill(source, focus, fromChat, name);
  }

  @callable()
  async listSkills(): Promise<SkillSummary[]> {
    return this.forge.listSkills();
  }

  @callable()
  async skillDetail(name: string, version: number): Promise<VersionDetail> {
    return this.forge.skillDetail(name, version);
  }

  @callable()
  async retestSkill(name: string, version: number): Promise<VersionDetail> {
    return this.forge.retestSkill(name, version);
  }

  @callable()
  async approveSkill(name: string, version: number): Promise<VersionDetail> {
    return this.forge.approveSkill(name, version);
  }

  @callable()
  async rejectSkill(name: string, version: number): Promise<void> {
    return this.forge.rejectSkill(name, version);
  }

  @callable()
  async rollbackSkill(name: string, version: number): Promise<VersionDetail> {
    return this.forge.rollbackSkill(name, version);
  }

  @callable()
  async setSkillEnabled(name: string, enabled: boolean): Promise<void> {
    return this.forge.setSkillEnabled(name, enabled);
  }

  @callable()
  async deleteSkill(name: string): Promise<void> {
    return this.forge.deleteSkill(name);
  }

  async activeSkillEntries(): Promise<ForgeSkillEntry[]> {
    return this.forge.activeSkillEntries();
  }

  async skillIsOffline(name: string): Promise<boolean> {
    return this.forge.skillIsOffline(name);
  }

  async runForgeScript(name: string, path: string, input: unknown): Promise<unknown> {
    return this.forge.runForgeScript(name, path, input);
  }

  // ---- What Pilot Learned ---------------------------------------------------------------------

  #learning?: LearningStore;
  get learning(): LearningStore {
    this.#learning ??= new LearningStore(this.sql.bind(this) as never);
    return this.#learning;
  }

  async recordSignal(input: SignalInput): Promise<void> {
    return this.reflection.recordSignal(input);
  }

  async recordFeedback(chatId: string, messageId: string, rating: 1 | -1, comment: string | null): Promise<void> {
    return this.reflection.recordFeedback(chatId, messageId, rating, comment);
  }

  @callable()
  async startReflection(trigger: "nightly" | "manual" = "manual"): Promise<string> {
    return this.reflection.startReflection(trigger);
  }

  async collectReflection(): Promise<ReflectionInput & { upTo: number }> {
    return this.reflection.collectReflection();
  }

  async reflectionSkillDraft(name: string): Promise<SkillDraft | null> {
    return this.reflection.reflectionSkillDraft(name);
  }

  async proposeSkillPatch(runId: string, name: string, input: SkillDraft, note: string, why: string, evidence: number[]): Promise<void> {
    return this.reflection.proposeSkillPatch(runId, name, input, note, why, evidence);
  }

  async saveReflection(runId: string, out: { rules: { text: string; why: string; evidence: number[] }[]; memoryRemovals: { line: string; why: string; evidence: number[] }[]; summary: string; readIds: number[]; upTo: number; }): Promise<{ proposals: number }> {
    return this.reflection.saveReflection(runId, out);
  }

  /** Scheduled: the nightly review's notice, held until the morning. */
  async sendReviewNotice(payload: { runId: string }): Promise<void> {
    return this.reflection.sendReviewNotice(payload);
  }

  async failReflection(runId: string, error: string): Promise<void> {
    return this.reflection.failReflection(runId, error);
  }

  @callable()
  async learningOverview(): Promise<{ proposals: ProposalView[]; rules: RuleView[]; runs: RunView[]; pendingSignals: number }> {
    return this.reflection.learningOverview();
  }

  @callable()
  async approveProposal(id: string, editedText?: string): Promise<void> {
    return this.reflection.approveProposal(id, editedText);
  }

  @callable()
  async rejectProposal(id: string): Promise<void> {
    return this.reflection.rejectProposal(id);
  }

  @callable()
  async addRule(text: string): Promise<RuleView> {
    return this.reflection.addRule(text);
  }

  @callable()
  async updateRule(id: string, text: string): Promise<void> {
    return this.reflection.updateRule(id, text);
  }

  @callable()
  async setRuleActive(id: string, active: boolean): Promise<void> {
    return this.reflection.setRuleActive(id, active);
  }

  @callable()
  async deleteRule(id: string): Promise<void> {
    return this.reflection.deleteRule(id);
  }

  async learnedRules(): Promise<string | null> {
    return this.reflection.learnedRules();
  }

  // ---- Export and import (Settings → Backup) ---------------------------------------------------

  // ---- Document export: reports, notes and chats as Markdown, HTML, PDF or Word; projects as zips --

  @callable()
  async exportDestinations(): Promise<{ email: boolean; telegram: boolean }> {
    return this.documents.exportDestinations();
  }

  @callable()
  async sendExport(kind: string, ref: string, format: string, to: "email" | "telegram"): Promise<{ to: string; fileName: string }> {
    return this.documents.sendExport(kind, ref, format, to);
  }

  // ---- Moving from Hermes or OpenClaw (portability/foreign.ts) ------------------------------

  async previewForeign(files: ForeignFile[]): Promise<ForeignPreview> {
    return this.foreignImport.previewForeign(files);
  }

  async importForeign(files: ForeignFile[], choose: ForeignChoices): Promise<ForeignReport> {
    return this.foreignImport.importForeign(files, choose);
  }

  async importBundle(b: Bundle): Promise<ImportReport> {
    return this.backup.importBundle(b);
  }

  // ---- Email ------------------------------------------------------------------------------

  async onEmail(email: AgentEmail): Promise<void> {
    return this.inboundEmail.onEmail(email);
  }

  @callable()
  async linkEmailAddress(address: string): Promise<PendingEmail> {
    return this.channelSetup.linkEmailAddress(address);
  }

  @callable()
  async cancelEmailAddress(address: string): Promise<void> {
    return this.channelSetup.cancelEmailAddress(address);
  }

  /** For the hub's services: note in the audit log something that changes who or what may act. */
  async audit(action: string, target?: string | null, detail?: unknown): Promise<void> {
    await writeAudit(createDb(this.env.DB), { userId: this.name, action, target, detail })
      .catch((err) => console.warn("[audit] not written", JSON.stringify({ action, error: String(err) })));
  }

  /** RPC from the web app, after devices were signed out: open connections end, and only a signed-in one gets back in. */
  async disconnectClients(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1012, "Sign-in changed");
      } catch {
        // Already closing.
      }
    }
  }

  /** Restart after a channel change so messengers remount. Tests turn it off. */
  restartOnChannelChange = true;
  /**
   * Messengers mount once per start, so a changed channel needs a fresh instance. Abort after the
   * callable has answered; open web clients reconnect by themselves.
   */
  restartSoon() {
    if (this.restartOnChannelChange) setTimeout(() => this.ctx.abort("channel settings changed"), 250);
  }

  // ---- Internals ----------------------------------------------------------------------------

  #mainReady?: Promise<void>;
  ensureMain(): Promise<void> {
    if (this.hasSubAgent(Chat, MAIN_CHAT_ID)) return Promise.resolve();
    this.#mainReady ??= this.spawn(MAIN_CHAT_ID, "Main", true).then(
      () => undefined,
      (err) => {
        this.#mainReady = undefined;
        throw err;
      },
    );
    return this.#mainReady;
  }

  async spawn(id: string, title: string, titled: boolean): Promise<ChatSummary> {
    await this.subAgent(Chat, id);
    const now = Date.now();
    this.sql`INSERT OR IGNORE INTO chat_meta (id, title, created_at, updated_at, titled)
             VALUES (${id}, ${title}, ${now}, ${now}, ${titled ? 2 : 0})`;
    this.refresh();
    return { id, title, createdAt: now, updatedAt: now, main: id === MAIN_CHAT_ID };
  }

  refresh() {
    const rows = this.sql<{ id: string; title: string; created_at: number; updated_at: number; preview: string | null; archived_at: number | null; project_id: string | null }>`
      SELECT id, title, created_at, updated_at, preview, archived_at, project_id FROM chat_meta`;
    const projects = this.projects.all().map((p) => this.projects.summary(p));
    const projectIds = new Set(projects.map((p) => p.id));
    const meta = new Map(rows.map((r) => [r.id, r]));
    const chats: ChatSummary[] = this.listSubAgents(Chat)
      .map((entry) => {
        const m = meta.get(entry.name);
        return {
          id: entry.name,
          title: m?.title ?? (entry.name === MAIN_CHAT_ID ? "Main" : "Chat"),
          createdAt: m?.created_at ?? entry.createdAt,
          updatedAt: m?.updated_at ?? entry.createdAt,
          preview: previewText(m?.preview ?? "") || undefined,
          main: entry.name === MAIN_CHAT_ID,
          ...(m?.archived_at && entry.name !== MAIN_CHAT_ID ? { archivedAt: m.archived_at } : {}),
          ...(m?.project_id && projectIds.has(m.project_id) && entry.name !== MAIN_CHAT_ID ? { projectId: m.project_id } : {}),
        };
      })
      .sort((a, b) => Number(Boolean(b.main)) - Number(Boolean(a.main)) || b.updatedAt - a.updatedAt);
    this.setState({ chats, projects });
  }
}
