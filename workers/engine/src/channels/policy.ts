import { CHANNEL_LABELS, type ChannelId } from "@nuxpilot/shared";
import type { ToolSet } from "ai";

/**
 * How the assistant behaves on each messenger. The messenger adapters convert Markdown to each
 * platform's own format where it has one, so these rules are about shape (length, tables,
 * headings), not syntax.
 */
export interface ChannelPolicy {
  label: string;
  instructions: string;
}

const NO_APPROVALS =
  "Tools that need the owner's approval are not available here; if one is needed, say so and suggest doing it in the NuxPilot web app. ";
/** Telegram shows Approve/Deny buttons for connector calls that need approval (Hub.parkApproval). */
const BUTTON_APPROVALS =
  "Connector tools that need the owner's approval send them Approve/Deny buttons here; the outcome comes back to you as a message starting \"[Approval]\". ";
/** Otherwise the model guesses one, from its own email address for example. */
const NO_WEB_ADDRESS = "The NuxPilot web app is at the owner's own private address, which you don't know: call it \"the web app\" and never write an address for it. ";
const MEDIA =
  "Photos the owner sends are attached to their message. A line starting \"[Voice note, transcribed]\" is what they said out loud: answer it like typed text, " +
  "allowing for transcription slips. Files they send are saved to the workspace, and the message says where.";

const CHANNELS: Record<ChannelId, ChannelPolicy> = {
  telegram: {
    label: CHANNEL_LABELS.telegram,
    instructions:
      "You are replying in Telegram. Keep replies short and conversational. Bold, italics, inline code, code blocks and links render; tables and headings do not, so use short lists instead.",
  },
  whatsapp: {
    label: CHANNEL_LABELS.whatsapp,
    instructions:
      "You are replying in WhatsApp. Keep replies short. Bold, italics and code render; tables, headings and Markdown links do not: write URLs out in full.",
  },
  messenger: {
    label: CHANNEL_LABELS.messenger,
    instructions:
      "You are replying in Facebook Messenger, which shows plain text only. No Markdown, tables or headings; write URLs out in full. Keep replies short.",
  },
  x: {
    label: CHANNEL_LABELS.x,
    instructions:
      "You are replying in an X direct message, which shows plain text only, and every message costs API credits. Be brief: one short message, no Markdown, URLs written out in full.",
  },
  slack: {
    label: CHANNEL_LABELS.slack,
    instructions:
      "You are replying in Slack. Keep replies short and easy to scan. Bold, italics, code, lists and links render; tables and headings do not, so use short lists instead.",
  },
  discord: {
    label: CHANNEL_LABELS.discord,
    instructions:
      "You are replying in Discord. Keep replies short: a message holds 2000 characters, and longer replies are split. Bold, italics, code blocks, lists, links and headings render; tables do not, so use short lists instead.",
  },
  email: {
    label: CHANNEL_LABELS.email,
    instructions:
      "You are replying by email; your reply is sent as plain text. Write a complete, self-contained reply in clear prose. No Markdown syntax (no **, #, or tables): use plain paragraphs and simple dashes for lists, and write URLs out in full. No greeting with a placeholder name and no signature.",
  },
};
const POLICIES: Record<string, ChannelPolicy | undefined> = CHANNELS;

export function channelPolicy(platform: string): ChannelPolicy {
  const p = POLICIES[platform] ?? {
    label: platform,
    instructions: "You are replying in a messaging app. Keep replies short; avoid tables and headings.",
  };
  return { ...p, instructions: `${p.instructions} ${platform === "telegram" ? BUTTON_APPROVALS : NO_APPROVALS}${NO_WEB_ADDRESS}${MEDIA}` };
}

export const channelLabel = (platform: string) => POLICIES[platform]?.label ?? platform;

/** Channels that deliver over a public webhook (email arrives through Email Routing instead). */
const WEBHOOK_CHANNELS = new Set(Object.keys(POLICIES).filter((id) => id !== "email"));

/** The channel a public webhook path belongs to: exactly /messengers/<known id>/webhook, else null. */
export function webhookChannel(pathname: string): string | null {
  const id = /^\/messengers\/([a-z]+)\/webhook$/.exec(pathname)?.[1];
  return id && WEBHOOK_CHANNELS.has(id) ? id : null;
}

/** Messenger turns cannot show approval prompts, so tools that need one are left out. */
export function withoutApprovalTools(tools: ToolSet): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).filter(([, t]) => !(t as { needsApproval?: unknown }).needsApproval),
  );
}

/**
 * How long after the person's last message a platform lets a business message them first.
 * WhatsApp and Messenger allow 24 hours (outside it, WhatsApp needs approved templates and
 * Messenger message tags). Telegram and X have no such window.
 */
export const REPLY_WINDOW_MS: Record<string, number> = {
  whatsapp: 24 * 60 * 60 * 1000,
  messenger: 24 * 60 * 60 * 1000,
};

/** A small margin so a message sent at the edge of the window is not refused. */
const WINDOW_MARGIN_MS = 5 * 60 * 1000;

export function windowOpen(platform: string, lastInboundAt: number | null, now = Date.now()): boolean {
  const window = REPLY_WINDOW_MS[platform];
  if (window === undefined) return true;
  return lastInboundAt !== null && now - lastInboundAt < window - WINDOW_MARGIN_MS;
}

export interface NoticeTarget {
  platform: string;
  threadId: string | null;
  lastInboundAt: number | null;
}

/**
 * Where a message Pilot starts can go besides the web app (which always gets it), best first:
 * the preferred platform if it can be reached now, then every other reachable linked account,
 * most recently used first. "web" means nowhere else. `mounted` lists the platforms that can
 * send right now. The caller tries them in order, so a failed send falls back to the next.
 */
export function noticeTargets<T extends NoticeTarget>(
  accounts: T[],
  preference: string,
  mounted: string[],
  now = Date.now(),
): T[] {
  if (preference === "web") return [];
  const reachable = accounts
    .filter((a) => a.threadId && mounted.includes(a.platform) && windowOpen(a.platform, a.lastInboundAt, now))
    .sort((a, b) => (b.lastInboundAt ?? 0) - (a.lastInboundAt ?? 0));
  if (preference === "auto") return reachable;
  return [...reachable.filter((a) => a.platform === preference), ...reachable.filter((a) => a.platform !== preference)];
}

/** The first choice of `noticeTargets`. */
export function pickNoticeTarget<T extends NoticeTarget>(
  accounts: T[],
  preference: string,
  mounted: string[],
  now = Date.now(),
): T | null {
  return noticeTargets(accounts, preference, mounted, now)[0] ?? null;
}
