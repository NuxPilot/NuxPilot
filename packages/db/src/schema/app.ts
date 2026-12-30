import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./auth";

const now = sql`(unixepoch('subsec') * 1000)`;
const createdAt = () => integer("created_at", { mode: "timestamp_ms" }).notNull().default(now);
const updatedAt = () => integer("updated_at", { mode: "timestamp_ms" }).notNull().default(now);

/** Install-wide key/value settings (owner id, signup policy, onboarding state, ...). */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  valueJson: text("value_json").notNull(),
  updatedAt: updatedAt(),
});

/**
 * chat: conversations and scheduled tasks. background: titles, research and the nightly review
 * (falls back to chat when unset). *_fallback: the backup used when that role's model fails.
 * vision: describes photos for a chat model that can't see them. reflection/coding: older, unused
 * in Settings (reflection is still honoured when present).
 */
export const MODEL_ROLES = ["chat", "background", "reflection", "coding", "chat_fallback", "background_fallback", "vision"] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

export const MODEL_PROVIDERS = ["workers_ai", "gateway_catalog", "gateway_byok", "direct_byok", "chatgpt_plan", "own_server"] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

export const DIRECT_VENDORS = ["deepseek", "anthropic", "openai", "google"] as const;
export type DirectVendor = (typeof DIRECT_VENDORS)[number];

/**
 * How a model role is served. Model ids are data, edited in Settings — never hard-coded.
 * Exactly one active profile per (user, role); enforced in code (SQLite has no partial unique on bool+... portable).
 */
export const modelProfiles = sqliteTable(
  "model_profiles",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: MODEL_ROLES }).notNull(),
    label: text("label").notNull(),
    provider: text("provider", { enum: MODEL_PROVIDERS }).notNull(),
    /** '@cf/...' for Workers AI, 'provider/model' for gateway routes, vendor model id for direct BYOK. */
    model: text("model").notNull(),
    /** direct_byok: whose key it is. Kept with `credentialId` after a switch to another provider. */
    vendor: text("vendor", { enum: DIRECT_VENDORS }),
    /** gateway_byok only: alias of a key stored in AI Gateway. */
    byokAlias: text("byok_alias"),
    /** direct_byok only: encrypted key in `credentials`. */
    credentialId: text("credential_id").references(() => credentials.id, { onDelete: "set null" }),
    maxOutputTokens: integer("max_output_tokens"),
    /** How many tokens the model can take in: longer chats are summarised to fit. Null = unknown. */
    contextTokens: integer("context_tokens"),
    /** Owner-entered prices for cost estimates (USD per million tokens). Null = unknown, counted as 0. */
    inputUsdPerMtok: real("input_usd_per_mtok"),
    outputUsdPerMtok: real("output_usd_per_mtok"),
    active: integer("active", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("model_profiles_user_role_idx").on(t.userId, t.role)],
);

/**
 * Encrypted secrets (LLM keys, tool API keys). AES-256-GCM, encrypted and decrypted only inside the
 * engine Worker. `keyVersion` selects the master key so keys can be rotated.
 */
export const credentials = sqliteTable(
  "credentials",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** llm: model keys. tool: skill secrets. cloudflare: the optional analytics token (Settings → Usage). */
    kind: text("kind", { enum: ["llm", "tool", "cloudflare"] }).notNull(),
    /** Tool secrets: how the Skill gateway injects it. */
    headerName: text("header_name"),
    headerPrefix: text("header_prefix"),
    allowedHostsJson: text("allowed_hosts_json").notNull().default("[]"),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    keyVersion: integer("key_version").notNull(),
    /** Last 4 characters, for display only. */
    hint: text("hint"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("credentials_user_name_idx").on(t.userId, t.name)],
);

/** Spending limits in USD (estimates). Checked before every turn. */
export const budgets = sqliteTable("budgets", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  dailyUsd: real("daily_usd"),
  monthlyUsd: real("monthly_usd"),
  hardStop: integer("hard_stop", { mode: "boolean" }).notNull().default(true),
  updatedAt: updatedAt(),
});

/** One row per model step, written by the engine. */
export const usageLedger = sqliteTable(
  "usage_ledger",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    ts: integer("ts", { mode: "timestamp_ms" }).notNull().default(now),
    agent: text("agent").notNull(),
    chatId: text("chat_id"),
    channel: text("channel"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    /** List price of the call. For Workers AI, part of it may fall inside the daily free allowance. */
    costUsdEst: real("cost_usd_est").notNull().default(0),
    /** Workers AI calls only: Cloudflare's billing unit (list price ÷ $0.011 per 1,000). 0 for everything else. */
    neurons: real("neurons").notNull().default(0),
  },
  (t) => [index("usage_ledger_user_ts_idx").on(t.userId, t.ts)],
);

/** Every config / secret / permission change. */
export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    userId: text("user_id"),
    ts: integer("ts", { mode: "timestamp_ms" }).notNull().default(now),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    target: text("target"),
    detailJson: text("detail_json"),
  },
  (t) => [index("audit_log_ts_idx").on(t.ts)],
);

/**
 * Long-term memory shared by every chat and channel. Rendered into each chat's system prompt as a
 * writable context block; the model writes it with `set_context`, the owner edits it in the UI.
 */
export const memoryBlocks = sqliteTable(
  "memory_blocks",
  {
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    content: text("content").notNull().default(""),
    updatedBy: text("updated_by").notNull().default("model"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.label] })],
);

/**
 * Every version of a memory block, newest last: who changed it (the assistant, from which chat,
 * or the owner) and the full text after the change. The Learned page shows the differences and
 * can restore any version. Trimmed to the latest 200 per block.
 */
export const memoryHistory = sqliteTable(
  "memory_history",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    /** The block's text after this change. */
    content: text("content").notNull(),
    /** "model", "owner" or "restore". */
    actor: text("actor").notNull(),
    /** The chat the assistant was in when it made the change. */
    chatId: text("chat_id"),
    createdAt: createdAt(),
  },
  (t) => [index("memory_history_user_label_idx").on(t.userId, t.label, t.createdAt)],
);

/** Thumbs up/down on assistant messages; feeds the reflection loop later. */
export const feedback = sqliteTable(
  "feedback",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    chatId: text("chat_id").notNull(),
    messageId: text("message_id").notNull(),
    rating: integer("rating").notNull(),
    comment: text("comment"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("feedback_message_idx").on(t.userId, t.chatId, t.messageId)],
);

/**
 * A messenger account linked to a user (Telegram user id, WhatsApp number, email address, ...).
 * Only linked accounts reach the assistant; everyone else gets a pairing code.
 * `thread_id` and `last_inbound_at` let the assistant message the account first, inside the
 * platform's reply window.
 */
export const channelIdentities = sqliteTable(
  "channel_identities",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    platformUserId: text("platform_user_id").notNull(),
    display: text("display"),
    threadId: text("thread_id"),
    lastInboundAt: integer("last_inbound_at", { mode: "timestamp_ms" }),
    verifiedAt: integer("verified_at", { mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [
    uniqueIndex("channel_identities_platform_idx").on(t.platform, t.platformUserId),
    index("channel_identities_user_idx").on(t.userId),
  ],
);

/** A stranger who messaged a channel and got a one-time code; the owner links them by entering it. */
export const pairingRequests = sqliteTable(
  "pairing_requests",
  {
    id: text("id").primaryKey(),
    platform: text("platform").notNull(),
    platformUserId: text("platform_user_id").notNull(),
    display: text("display"),
    threadId: text("thread_id"),
    code: text("code").notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("pairing_requests_sender_idx").on(t.platform, t.platformUserId),
    index("pairing_requests_code_idx").on(t.code),
  ],
);

/**
 * Keys other apps use to reach the assistant: the OpenAI-compatible API (/v1) and the MCP
 * server (/mcp). Only a SHA-256 of the key is kept (keys are 256 random bits, so a fast hash is
 * enough); the key itself is shown once. `clientId` is set when the key was issued to an app
 * through "Sign in with NuxPilot" (OAuth) instead of being made on the API page.
 */
export const accessKeys = sqliteTable(
  "access_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** JSON array of "chat" | "read" | "write". */
    scopesJson: text("scopes_json").notNull(),
    keyHash: text("key_hash").notNull(),
    /** The key's last 4 characters, to tell keys apart. */
    keyHint: text("key_hint").notNull(),
    clientId: text("client_id"),
    createdAt: createdAt(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    /** When it stops working. Null: never. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  },
  (t) => [uniqueIndex("access_keys_hash_idx").on(t.keyHash), index("access_keys_user_idx").on(t.userId)],
);

/** Apps that registered themselves to sign in with NuxPilot (OAuth dynamic client registration). */
export const oauthClients = sqliteTable("oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  redirectUrisJson: text("redirect_uris_json").notNull(),
  createdAt: createdAt(),
});

/** One-time codes from the consent page, swapped for a key at /oauth/token. Ten minutes. */
export const oauthCodes = sqliteTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scopesJson: text("scopes_json").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * Public share links: a frozen, read-only copy of one chat's text. The link carries a random
 * token; only its SHA-256 is stored. Deleting the row (revoke, chat deleted) ends the link.
 */
export const shares = sqliteTable(
  "shares",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    chatId: text("chat_id").notNull(),
    title: text("title").notNull(),
    /** JSON SharedChat: assistant name, start date and the user/assistant text turns. */
    snapshotJson: text("snapshot_json").notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    views: integer("views").notNull().default(0),
    lastViewedAt: integer("last_viewed_at", { mode: "timestamp_ms" }),
  },
  (t) => [uniqueIndex("shares_token_idx").on(t.tokenHash), index("shares_user_idx").on(t.userId), index("shares_chat_idx").on(t.userId, t.chatId)],
);
