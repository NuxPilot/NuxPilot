/**
 * Voice replies: the assistant's answer read aloud (Workers AI Deepgram Aura 2) and sent to
 * Telegram as a voice message, after the text reply. Off by default; the owner chooses in
 * Settings → Channels whether it answers only their voice notes or every message.
 */

/** Text to speech for voice replies (Deepgram Aura 2 on Workers AI), billed per 1,000 characters. */
export const VOICE_MODEL = "@cf/deepgram/aura-2-en" as const;
/** Speech to text for voice notes and the mic button, billed per audio minute. */
export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

export const VOICE_MODES = ["off", "voice-notes", "always"] as const;
export type VoiceMode = (typeof VOICE_MODES)[number];

/** A few of Aura 2's English voices, with plain labels for the settings page. */
export const VOICES = [
  { id: "luna", label: "Luna (warm, female)" },
  { id: "asteria", label: "Asteria (clear, female)" },
  { id: "athena", label: "Athena (calm, female)" },
  { id: "orion", label: "Orion (approachable, male)" },
  { id: "apollo", label: "Apollo (confident, male)" },
  { id: "arcas", label: "Arcas (natural, male)" },
] as const;
export type VoiceId = (typeof VOICES)[number]["id"];

export interface VoiceSettings {
  mode: VoiceMode;
  voice: VoiceId;
}

export const DEFAULT_VOICE: VoiceSettings = { mode: "off", voice: "luna" };

export function voiceSettings(saved: { mode?: unknown; voice?: unknown } | undefined): VoiceSettings {
  const mode = VOICE_MODES.includes(saved?.mode as VoiceMode) ? (saved!.mode as VoiceMode) : DEFAULT_VOICE.mode;
  const voice = VOICES.some((v) => v.id === saved?.voice) ? (saved!.voice as VoiceId) : DEFAULT_VOICE.voice;
  return { mode, voice };
}

/** Marks a message that came in as a voice note (see inbound-media.ts). */
export const VOICE_NOTE_MARK = "[Voice note, transcribed]";

/** Whether this reply should also be spoken. */
export function wantsVoice(mode: VoiceMode, userText: string): boolean {
  return mode === "always" || (mode === "voice-notes" && userText.includes(VOICE_NOTE_MARK));
}

/** Aura reads at most about 2,000 characters per request; longer answers are cut at a sentence. */
export const MAX_SPOKEN_CHARS = 1800;

/**
 * Text worth reading aloud: Markdown syntax, code and bare URLs removed, kept under the limit.
 * Empty when nothing speakable is left (a reply that is only code, say).
 */
export function speakable(markdown: string): string {
  let t = markdown
    .replace(/```[\s\S]*?```/g, " (code is in the text message) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " (link in the text message) ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\|/g, " ")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
  if (t.length > MAX_SPOKEN_CHARS) {
    const cut = t.slice(0, MAX_SPOKEN_CHARS);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "), cut.lastIndexOf("\n"));
    t = `${(end > MAX_SPOKEN_CHARS / 2 ? cut.slice(0, end + 1) : cut).trim()} The rest is in the text message.`;
  }
  return /[a-z0-9]/i.test(t) ? t : "";
}

/** The audio bytes from a Workers AI text-to-speech result, whatever shape it arrives in. */
export async function audioBytes(result: unknown): Promise<Uint8Array> {
  if (result instanceof Uint8Array) return result;
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  if (result instanceof ReadableStream) return new Uint8Array(await new Response(result).arrayBuffer());
  if (result instanceof Response) return new Uint8Array(await result.arrayBuffer());
  const b64 = typeof result === "string" ? result : (result as { audio?: unknown } | null)?.audio;
  if (typeof b64 === "string" && b64.length) {
    const bin = atob(b64);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }
  throw new Error("The speech model returned no audio.");
}
