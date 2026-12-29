import type { LinkedIdentity, PendingEmail } from "../../channels/identity";
import type { VoiceSettings } from "../../channels/voice";
import type { ApprovalPolicy } from "../../mcp";
import type { ProjectSummary } from "../../projects";
import type { LinkStatus } from "../discord-link";

/** Markdown to convert is a report or note: past this it is something else. */
export const MAX_EXPORT_SOURCE_BYTES = 2 * 1024 * 1024;

/** What `open_file` gets back: text (documents; an image's description), image bytes, or why not. */
export type OpenedFile =
  | { error: string }
  | { path: string; name: string; mediaType: string; size: number; text?: string; data?: string };

/** What an import did, for the Backup page. */
export interface ImportReport {
  /** Settings that came in, such as "timezone". */
  settings: string[];
  chats: number;
  messages: number;
  projects: number;
  files: number;
  filesSkipped: number;
  skills: number;
  tasks: number;
  rules: number;
  memory: string[];
  notes: string[];
}

/** Moving from Hermes or OpenClaw: what the owner ticked on the preview. */
export interface ForeignChoices {
  aboutYou?: boolean;
  notes?: boolean;
  persona?: boolean;
  name?: boolean;
  skills?: boolean;
  tasks?: boolean;
  files?: boolean;
}

export interface ForeignPreview {
  source: string;
  aboutYou: string[];
  notes: string[];
  persona: string | null;
  name: string | null;
  skills: { name: string; description: string; references: number; skipped: number; exists: boolean; problem: string | null }[];
  tasks: { title: string; schedule: string; becomes: string | null; problem: string | null }[];
  files: number;
  remarks: string[];
}

export interface ForeignReport {
  source: string;
  facts: number;
  notes: number;
  persona: boolean;
  name: string | null;
  skills: number;
  tasks: number;
  files: number;
  notesForYou: string[];
}

/** An active skill as a chat's skills catalog takes it (agents `SkillManifestEntry`). */
export interface ForgeSkillEntry {
  name: string;
  description: string;
  body: string;
  metadata: Record<string, string>;
  resources: { path: string; content: string; kind: "script" | "reference" }[];
}

export const MAIN_CHAT_ID = "main";

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  preview?: string;
  /** The main chat: channels (Telegram, email, ...) post here. Cannot be deleted or archived. */
  main?: boolean;
  /** When the owner archived it: hidden from the chat list until unarchived or it gets a new message. */
  archivedAt?: number;
  /** The project it belongs to, if any. The main chat is never in one. */
  projectId?: string;
}

/** Where a message Pilot started went. `problems` lists apps that were tried and failed. */
export interface NoticeResult {
  web: boolean;
  messenger: string | null;
  problems: string[];
  /** Devices that got a push notification. */
  pushed?: number;
}

/** A browser or phone that gets push notifications (Settings → Channels → Notifications). */
export interface PushDevice {
  id: string;
  label: string;
  createdAt: number;
  lastOkAt: number | null;
  lastError: string | null;
}

/** How a channel is doing, for the Channels page. Times are ms since epoch; null = never. */
export interface ChannelHealth {
  /** The last webhook the platform delivered and we accepted. */
  lastEventAt: number | null;
  /** The last time the platform checked the webhook URL (Meta verify token, X CRC). */
  verifiedAt: number | null;
  /** The last webhook we refused, and its status (401/403: signature or secret mismatch). */
  rejectedAt: number | null;
  rejectStatus: number | null;
  /** The last message we failed to send there. */
  lastErrorAt: number | null;
  lastError: string | null;
}

export interface ChannelsOverview {
  channels: {
    id: string;
    label: string;
    configured: boolean;
    /** Where the settings come from: Worker secrets or Settings → Channels. */
    source: "secret" | "settings" | null;
    account: string | null;
    webhookPath: string;
    /** Meta channels: the token to paste into the app's webhook settings. */
    verifyToken: string | null;
    /** Partial: a channel that never saw traffic has no row. `problem` is the platform's own report (Telegram). */
    health: Partial<ChannelHealth> & { problem: string | null };
  }[];
  /** Where messages Pilot starts go besides the web app: "auto", "web" or a platform id. */
  noticePreference: string;
  /** Voice replies in Telegram. */
  voice: VoiceSettings;
  /** Email needs no connection here: Email Routing on the user's domain sends mail to the engine. */
  email: { accountAddress: string | null; assistantAddress: string | null; lastInboundAt: number | null; lastError: string | null; lastErrorAt: number | null; pending: PendingEmail[] };
  identities: (LinkedIdentity & { label: string })[];
  pending: { platform: string; label: string; display: string | null; createdAt: number; expiresAt: number }[];
  /** Discord: how DMs arrive (checking on a timer, or Instant DMs) and how that is going. */
  discord: (LinkStatus & { endpointSet: boolean; inviteUrl: string | null }) | null;
  /** Slack: the app manifest to paste into Slack, with this app's Events URL filled in by the page. */
  slackManifest: Record<string, unknown>;
}

export interface HubState {
  chats: ChatSummary[];
  projects: ProjectSummary[];
}

export interface McpServerView {
  id: string;
  name: string;
  url: string;
  state: string;
  authUrl: string | null;
  error: string | null;
  policy: ApprovalPolicy;
  tools: { name: string; description?: string; readOnly: boolean }[];
}
