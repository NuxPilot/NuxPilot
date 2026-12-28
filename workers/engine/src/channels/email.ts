import { createMimeMessage } from "mimetext";
import { addressParser } from "postal-mime";

/**
 * Email channel helpers. Mail reaches the engine through Cloudflare Email Routing ("Send to a
 * Worker"); Pilot answers with `message.reply()`, which Email Routing allows towards the sender
 * of a message that passed its checks. No sending domain setup is needed.
 */

export interface MailHeader {
  key: string;
  value: string;
}

export type SenderVerdict = { ok: true; via: "dmarc" | "dkim" | "spf" } | { ok: false; reason: string };

const CLOUDFLARE_AUTHSERV = "mx.cloudflare.net";

const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1).toLowerCase();
const aligned = (fromDomain: string, d: string | undefined) =>
  !!d && (fromDomain === d.toLowerCase() || fromDomain.endsWith(`.${d.toLowerCase()}`));

/**
 * Is the From address genuine? Reads the authentication results Cloudflare's mail servers added
 * on arrival. Only the topmost such header counts: a sender can put fake ones further down, but
 * cannot get above the one Cloudflare prepends. Passes on DMARC for the From domain, or on DKIM or
 * SPF aligned with it. The domain is compared because a malformed From can be read as one address
 * here and as another by the mail server that checked it.
 */
export function verifySender(headers: MailHeader[], fromAddress: string): SenderVerdict {
  const results = headers.find(
    (h) =>
      (h.key === "arc-authentication-results" || h.key === "authentication-results") &&
      h.value.toLowerCase().includes(CLOUDFLARE_AUTHSERV),
  );
  if (!results) return { ok: false, reason: "no authentication results from Cloudflare" };
  const v = results.value.toLowerCase();
  const fromDomain = domainOf(fromAddress);

  const dmarc = /\bdmarc=pass\b[^;]*?\bheader\.from=([a-z0-9.-]+)/.exec(v);
  if (dmarc && dmarc[1] === fromDomain) return { ok: true, via: "dmarc" };
  for (const m of v.matchAll(/\bdkim=pass\b[^;]*?\bheader\.d=([a-z0-9.-]+)/g)) {
    if (aligned(fromDomain, m[1])) return { ok: true, via: "dkim" };
  }
  const spf = /\bspf=pass\b[^;]*?\bsmtp\.mailfrom=(?:[^@\s;]*@)?([a-z0-9.-]+)/.exec(v);
  if (spf && aligned(fromDomain, spf[1])) return { ok: true, via: "spf" };
  return { ok: false, reason: "SPF, DKIM and DMARC did not pass for the From domain" };
}

/** The one address a mail is from. Null when there is none, or more than one could be meant. */
export function soleSender(headers: MailHeader[]): string | null {
  const from = headers.filter((h) => h.key === "from");
  if (from.length !== 1) return null;
  const list = addressParser(from[0]!.value);
  return list.length === 1 && list[0]!.address ? list[0]!.address : null;
}

/** Mail clients that never want a reply: auto-responders, mailing lists, bounces. */
export function isAutomated(headers: MailHeader[]): boolean {
  const get = (k: string) => headers.find((h) => h.key === k)?.value.toLowerCase() ?? "";
  const auto = get("auto-submitted");
  if (auto && auto !== "no") return true;
  if (/\b(bulk|junk|list|auto_reply)\b/.test(get("precedence"))) return true;
  if (headers.some((h) => h.key === "x-autoreply" || h.key === "x-autorespond" || h.key === "list-id")) return true;
  return /^(mailer-daemon|postmaster|no-?reply)@/.test(get("from").replace(/.*</, ""));
}

/** The new part of a reply: drops the quoted history most clients append. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const cut = lines.findIndex(
    (l, i) =>
      /^On .{4,200} wrote:\s*$/.test(l.trim()) ||
      (/^On .{4,200}$/.test(l.trim()) && /wrote:\s*$/.test(lines[i + 1]?.trim() ?? "")) ||
      /^-{2,}\s*Original Message\s*-{2,}$/i.test(l.trim()) ||
      (/^From:\s/.test(l) && /^(Sent|Date):\s/.test(lines[i + 1] ?? "")) ||
      /^>/.test(l),
  );
  const kept = (cut >= 0 ? lines.slice(0, cut) : lines).join("\n");
  return kept.replace(/\n{3,}/g, "\n\n").trim();
}

/** Plain text from an HTML-only message (no DOM in Workers; good enough for a prompt). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const replySubject = (subject: string | undefined) => {
  const s = (subject ?? "").trim();
  if (!s) return "Re: your message";
  return /^re:/i.test(s) ? s : `Re: ${s}`;
};

export interface ReplyInput {
  /** Pilot's address: the one the mail was sent to. */
  from: string;
  fromName: string;
  to: string;
  subject: string | undefined;
  messageId: string | undefined;
  references: string | undefined;
  text: string;
}

/** A plain-text reply, threaded under the original, with a Message-ID of its own. */
export function buildReply(input: ReplyInput): string {
  const msg = createMimeMessage();
  msg.setSender({ addr: input.from, name: input.fromName });
  msg.setRecipient(input.to);
  msg.setSubject(replySubject(input.subject));
  msg.setHeader("Message-ID", `<${crypto.randomUUID()}@${domainOf(input.from)}>`);
  if (input.messageId) {
    msg.setHeader("In-Reply-To", input.messageId);
    msg.setHeader("References", [input.references, input.messageId].filter(Boolean).join(" "));
  }
  // Stops other auto-responders from answering Pilot (RFC 3834).
  msg.setHeader("Auto-Submitted", "auto-replied");
  // Base64 keeps any non-ASCII text (dashes, accents, emoji) intact. mimetext writes `data` as
  // given, so it is encoded here.
  msg.addMessage({ contentType: "text/plain", data: base64Lines(input.text), encoding: "base64" });
  return msg.asRaw();
}

/** UTF-8 text as base64 in 76-character lines (RFC 2045). */
export function base64Lines(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return (btoa(bin).match(/.{1,76}/g) ?? []).join("\r\n");
}

/** A file name safe for the workspace: no paths, no control characters. */
export function safeAttachmentName(name: string | null | undefined, index: number): string {
  // eslint-disable-next-line no-control-regex -- control characters are what it removes
  const base = (name ?? "").split(/[\\/]/).pop()?.replace(/[\u0000-\u001f<>:"|?*]/g, "_").trim();
  return base && base !== "." && base !== ".." ? base.slice(0, 120) : `attachment-${index + 1}`;
}

// ---- Mail the assistant starts (Email Service `send_email` binding) -------------------------------

/** A subject for a message the assistant starts: its first line, shortened. */
export function noticeSubject(text: string, name = "Pilot"): string {
  const first = text.trim().split(/\r?\n/)[0]?.replace(/\s+/g, " ").trim() ?? "";
  if (!first) return `A message from ${name}`;
  return first.length > 78 ? `${first.slice(0, 77).trimEnd()}…` : first;
}

/** The plain-text body: the message, then how to answer. */
export function noticeBody(text: string, name = "Pilot"): string {
  return `${text.trim()}\n\n--\nReply to this email to answer ${name}.`;
}

/** What the owner should do about an Email Service error, by its code. */
export function sendErrorText(err: unknown, from: string): string {
  const code = (err as { code?: string } | null)?.code ?? "";
  const domain = from.split("@")[1] ?? "your domain";
  switch (code) {
    case "E_SENDER_DOMAIN_NOT_AVAILABLE":
    case "E_SENDER_DOMAIN_NOT_CONFIGURED":
      return `Email sending isn't enabled for ${domain}. Onboard it in the Cloudflare dashboard (Compute → Email Service → Email Sending) or with: wrangler email sending enable ${domain}`;
    case "E_EMAIL_SENDING_NOT_READY":
      return `Email sending for ${domain} is still being set up. Try again in a few minutes.`;
    case "E_RECIPIENT_NOT_ALLOWED":
    case "E_RECIPIENT_PLAN_RESTRICTED":
      return "Cloudflare refused the recipient. Email sending needs the Workers Paid plan to mail unverified addresses.";
    case "E_RECIPIENT_SUPPRESSED":
      return "Your address is on Cloudflare's suppression list after a bounce or complaint. Remove it under Email Sending → Suppressions.";
    case "E_RATE_LIMIT_EXCEEDED":
    case "E_DAILY_LIMIT_EXCEEDED":
      return "The email sending limit was reached. Try again later.";
    default:
      return `Email could not be sent${code ? ` (${code})` : ""}: ${err instanceof Error ? err.message : String(err)}`;
  }
}
