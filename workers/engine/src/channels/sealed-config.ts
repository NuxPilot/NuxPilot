import { type KeyEnv, needsRotation, open, type Sealed, seal } from "@nuxpilot/crypto";

/**
 * Channel settings rows (`channel_config` in the hub's SQLite) that hold bot tokens and app
 * secrets are sealed with the credentials envelope, like model keys in D1. The hub opens them once
 * per start, in `configureChannels()` (async, awaited by Think before it reads the synchronous
 * `getMessengers()`), and keeps them in memory.
 *
 * A row is either `{ "sealed": { ciphertext, iv, keyVersion } }` or, from before sealing (and for
 * rows with nothing secret in them), the plain settings object.
 */

/** Rows that carry tokens or secrets ("push": the VAPID private key). `email` (an address) and `notify` (a choice) stay plain. */
export const SEALED_CHANNELS = new Set(["telegram", "whatsapp", "messenger", "x", "slack", "discord", "push"]);

export type ChannelSettings = Record<string, string>;

/** Binds a sealed row to its user and channel, so a row copied elsewhere won't open. */
export const channelAad = (userId: string, id: string) => `${userId}:channel:${id}`;

export async function encodeChannelRow(env: KeyEnv, userId: string, id: string, settings: ChannelSettings): Promise<string> {
  if (!SEALED_CHANNELS.has(id)) return JSON.stringify(settings);
  return JSON.stringify({ sealed: await seal(env, JSON.stringify(settings), channelAad(userId, id)) });
}

export type DecodedRow =
  | { ok: true; settings: ChannelSettings; /** Should be written again (plaintext secret, or an old key). */ reseal: boolean }
  | { ok: false; error: string };

export async function decodeChannelRow(env: KeyEnv, userId: string, id: string, json: string): Promise<DecodedRow> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  const sealed = (parsed as { sealed?: Sealed } | null)?.sealed;
  if (!sealed) {
    // Plain: fine for rows with nothing secret; a token row from before sealing gets sealed now.
    return { ok: true, settings: parsed as ChannelSettings, reseal: SEALED_CHANNELS.has(id) };
  }
  try {
    const settings = JSON.parse(await open(env, sealed, channelAad(userId, id))) as ChannelSettings;
    return { ok: true, settings, reseal: needsRotation(env, sealed) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
