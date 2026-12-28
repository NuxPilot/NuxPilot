import { VOICE_NOTE_MARK } from "./voice";
/**
 * Photos, voice notes and files the owner sends from a messaging app. Think only tells the model
 * an attachment exists ("Attachments: - file_123 (image/jpeg)"), so the hub's `toEvent` runs this
 * first, while the platform's download closure is still live:
 *
 * - photos are stored like web-chat images (an `r2:` link on the attachment), and the chat hands
 *   the picture to the model before each turn;
 * - voice notes and audio are transcribed (Workers AI Whisper) into the message text;
 * - any other file is saved to /workspace/uploads/<platform>/<date>/ and its path added to the text.
 *
 * Only messages from the owner's linked accounts are handled. Anyone else's attachments are
 * dropped unread: strangers only ever reach the pairing gate.
 */
import type { MessengerAttachment, MessengerEvent, MessengerMessage } from "@cloudflare/think/messengers";
import { CHAT_IMAGE_TYPES, MAX_CHAT_IMAGE_BYTES } from "../stored-files";

export const MAX_ATTACHMENTS_PER_MESSAGE = 6;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Whisper takes the audio as base64 in one request; long recordings are refused politely. */
export const MAX_AUDIO_BYTES = 20 * 1024 * 1024;

export interface InboundMediaDeps {
  /** Is this sender one of the owner's linked accounts on this platform? */
  isOwner(platform: string, userId: string): Promise<boolean>;
  /** Store a photo; returns its `r2:` link. */
  saveImage(bytes: Uint8Array, mediaType: string): Promise<string>;
  /** Save a file to the workspace; returns its path. */
  saveFile(platform: string, name: string, bytes: Uint8Array): Promise<string>;
  /** Speech to text. */
  transcribe(bytes: Uint8Array, mediaType: string): Promise<string>;
}

/** What the bytes are, when the platform didn't say (Telegram photos often carry no type). */
export function sniffType(bytes: Uint8Array): string | null {
  const b = bytes;
  const ascii = (start: number, s: string) => [...s].every((c, i) => b[start + i] === c.charCodeAt(0));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && ascii(1, "PNG")) return "image/png";
  if (ascii(0, "GIF8")) return "image/gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (ascii(0, "RIFF") && ascii(8, "WAVE")) return "audio/wav";
  if (ascii(0, "OggS")) return "audio/ogg";
  if (ascii(0, "ID3") || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)) return "audio/mpeg";
  if (ascii(4, "ftyp")) return ascii(8, "M4A") ? "audio/mp4" : "video/mp4";
  if (ascii(0, "%PDF")) return "application/pdf";
  return null;
}

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "video/mp4": "mp4",
  "application/pdf": "pdf",
};

/** A safe file name: the sender's if it has one, else a dated one with the right extension. */
export function fileName(attachment: MessengerAttachment, mediaType: string, index: number): string {
  const given = (attachment.name ?? "").split(/[\\/]/).pop()!.replace(/[^\w.\- ()]+/g, "_").replace(/^\.+/, "").slice(0, 100).trim();
  if (given && /\.[a-z0-9]{1,8}$/i.test(given)) return given;
  const ext = EXT[mediaType.split(";")[0]!.trim()] ?? "bin";
  const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, "");
  return `${given || "file"}-${stamp}-${index + 1}.${ext}`;
}

const baseType = (t: string) => t.split(";")[0]!.trim().toLowerCase();

async function bytesOf(a: MessengerAttachment): Promise<Uint8Array | null> {
  const buf = a.data ?? (a.fetch ? await a.fetch() : undefined);
  return buf && buf.byteLength ? new Uint8Array(buf) : null;
}

/** Store one message's attachments and note what happened to each in its text. */
async function ingestMessage(platform: string, message: MessengerMessage, deps: InboundMediaDeps): Promise<void> {
  if (!message.attachments.length) return;
  if (!(await deps.isOwner(platform, message.author.userId))) {
    message.attachments = [];
    return;
  }
  const notes: string[] = [];
  const kept: MessengerAttachment[] = [];
  const extra = message.attachments.length - MAX_ATTACHMENTS_PER_MESSAGE;
  for (const [i, a] of message.attachments.slice(0, MAX_ATTACHMENTS_PER_MESSAGE).entries()) {
    let bytes: Uint8Array | null = null;
    try {
      bytes = await bytesOf(a);
    } catch (err) {
      console.warn("[inbound] download failed", JSON.stringify({ platform, error: String(err) }));
    }
    if (!bytes) {
      notes.push(`[An attachment (${a.name ?? a.mediaType ?? "file"}) could not be downloaded from ${platform}.]`);
      continue;
    }
    const type = baseType(a.mediaType && a.mediaType !== "application/octet-stream" ? a.mediaType : (sniffType(bytes) ?? a.mediaType ?? "application/octet-stream"));
    const out: MessengerAttachment = { id: a.id, name: a.name, mediaType: type, size: bytes.byteLength, fetchMetadata: a.fetchMetadata };
    try {
      if (CHAT_IMAGE_TYPES.has(type) && bytes.byteLength <= MAX_CHAT_IMAGE_BYTES) {
        out.url = await deps.saveImage(bytes, type);
        out.name ??= "photo";
        kept.push(out);
        continue;
      }
      if (type.startsWith("audio/")) {
        if (bytes.byteLength > MAX_AUDIO_BYTES) {
          notes.push(`[A voice note too long to transcribe (${Math.round(bytes.byteLength / 1024 / 1024)} MB). Ask for a shorter one or a written message.]`);
          continue;
        }
        const text = (await deps.transcribe(bytes, type)).trim();
        notes.push(text ? `${VOICE_NOTE_MARK} ${text}` : "[A voice note with no words in it.]");
        continue;
      }
      if (bytes.byteLength > MAX_FILE_BYTES) {
        notes.push(`[A file too large to save (${Math.round(bytes.byteLength / 1024 / 1024)} MB, the limit is 25 MB).]`);
        continue;
      }
      out.url = await deps.saveFile(platform, fileName(a, type, i), bytes);
      kept.push(out);
      notes.push(`[File saved to ${out.url}. Open it with open_file.]`);
    } catch (err) {
      console.warn("[inbound] attachment failed", JSON.stringify({ platform, type, error: String(err) }));
      notes.push(`[An attachment (${type}) could not be processed: ${err instanceof Error ? err.message : String(err)}]`);
    }
  }
  if (extra > 0) notes.push(`[${extra} more attachment${extra === 1 ? "" : "s"} skipped: at most ${MAX_ATTACHMENTS_PER_MESSAGE} per message.]`);
  message.attachments = kept;
  if (notes.length) message.text = [message.text.trim(), ...notes].filter(Boolean).join("\n\n");
}

/** Process every message an event carries (a burst folds earlier ones into `skipped`). */
export async function ingestInboundMedia(event: MessengerEvent, deps: InboundMediaDeps): Promise<MessengerEvent> {
  for (const m of [...(event.skipped ?? []), ...(event.message ? [event.message] : [])]) {
    await ingestMessage(event.messengerId, m, deps);
  }
  return event;
}

/** The photo links (`r2:`) on a stored messenger user message, from its metadata. */
export function messengerImageLinks(metadata: unknown): { url: string; mediaType: string }[] {
  const ctx = (metadata as { messenger?: { message?: MessengerMessage; skipped?: MessengerMessage[] } } | undefined)?.messenger;
  if (!ctx) return [];
  return [...(ctx.skipped ?? []), ...(ctx.message ? [ctx.message] : [])]
    .flatMap((m) => m.attachments ?? [])
    .filter((a) => typeof a.url === "string" && a.url.startsWith("r2:") && CHAT_IMAGE_TYPES.has(a.mediaType ?? ""))
    .map((a) => ({ url: a.url!, mediaType: a.mediaType! }));
}
