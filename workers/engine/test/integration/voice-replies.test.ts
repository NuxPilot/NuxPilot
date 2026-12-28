import { env, runInDurableObject } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Hub } from "../../src/agents/hub";
import { approvePairing, requestPairing } from "../../src/channels/identity";

// Spoken replies on Telegram: the owner's setting decides, Aura 2 speaks, Telegram gets an .ogg.
const OWNER = "owner-voice";
const BOT = { token: "123456789:AAEXAMPLEexampleEXAMPLEexample_5678", username: "pilot_voice_bot", secret: "hook-secret" };
const OGG = new Uint8Array([79, 103, 103, 83, 0, 2]);
const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, OWNER), (hub: Hub) => fn(hub));

/** Telegram faked (records each method and its form fields) and Workers AI faked (records what it was asked to say). */
function fakes(hub: Hub) {
  const sent: { method: string; chatId: string | null; file: File | null }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = String(input instanceof Request ? input.url : input).split("/").pop()!;
    const form = init?.body instanceof FormData ? init.body : null;
    sent.push({ method, chatId: form ? String(form.get("chat_id")) : null, file: (form?.get("voice") as File | null) ?? null });
    return Response.json({ ok: true, result: true });
  }));
  const spoken: { text: string; speaker: string; encoding: string; container: string }[] = [];
  const h = hub as unknown as { env: Env };
  const realEnv = h.env;
  h.env = { ...realEnv, AI: { run: async (_m: string, input: never) => (spoken.push(input), OGG) } as unknown as Ai };
  return { sent, spoken, restore: () => (h.env = realEnv) };
}

beforeAll(async () => {
  await createDb(env.DB).insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
  await runInDurableObject(env.Hub.get(env.Hub.idFromName(OWNER)), (_i, state: DurableObjectState) => {
    state.storage.sql.exec("CREATE TABLE IF NOT EXISTS channel_config (id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    state.storage.sql.exec("INSERT OR REPLACE INTO channel_config (id, config_json, updated_at) VALUES ('telegram', ?, 0)", JSON.stringify(BOT));
  });
  const r = await requestPairing(env, { platform: "telegram", platformUserId: "5151", display: "Owner", threadId: "telegram:5151" });
  await approvePairing(env, OWNER, "code" in r ? r.code : "");
});

afterEach(() => vi.unstubAllGlobals());

describe("voice replies in Telegram", () => {
  it("is off until the owner turns it on, and refuses unknown settings", async () => {
    await inHub(async (hub) => {
      const f = fakes(hub);
      try {
        expect((await hub.channelsOverview()).voice).toEqual({ mode: "off", voice: "luna" });
        await hub.maybeVoiceReply({ threadId: "telegram:5151", userText: "[Voice note, transcribed] hi", replyText: "Hello!" });
        expect(f.spoken).toHaveLength(0);
        await expect(hub.setVoiceReplies("loud", "luna")).rejects.toThrow(/Unknown option/);
        await expect(hub.setVoiceReplies("off", "robot")).rejects.toThrow(/Unknown voice/);
      } finally {
        f.restore();
      }
    });
  });

  it("answers a voice note with a voice message, but not a typed message, in voice-notes mode", async () => {
    await inHub(async (hub) => {
      const f = fakes(hub);
      try {
        expect(await hub.setVoiceReplies("voice-notes", "orion")).toEqual({ mode: "voice-notes", voice: "orion" });
        await hub.maybeVoiceReply({ threadId: "telegram:5151", userText: "typed", replyText: "Not spoken." });
        expect(f.spoken).toHaveLength(0);

        await hub.maybeVoiceReply({ threadId: "telegram:5151", userText: "[Voice note, transcribed] what's on", replyText: "**Lunch** at noon. See https://x.test" });
        expect(f.spoken).toEqual([{ text: "Lunch at noon. See (link in the text message)", speaker: "orion", encoding: "opus", container: "ogg" }]);
        const voice = f.sent.find((s) => s.method === "sendVoice")!;
        expect(voice.chatId).toBe("5151");
        expect(voice.file!.name).toBe("reply.ogg");
        expect(new Uint8Array(await voice.file!.arrayBuffer())).toEqual(OGG);
      } finally {
        f.restore();
      }
    });
  });

  it("sends a sample to the linked account, and shows a failed reply on the Channels page", async () => {
    await inHub(async (hub) => {
      const f = fakes(hub);
      try {
        await hub.sendVoiceSample("athena");
        expect(f.spoken[0]!.speaker).toBe("athena");
        expect(f.spoken[0]!.text).toContain("This is the Athena voice.");

        await hub.setVoiceReplies("always", "luna");
        vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, description: "Bad Request: chat not found" })));
        await hub.maybeVoiceReply({ threadId: "telegram:5151", userText: "typed", replyText: "Hi" });
        const tg = (await hub.channelsOverview()).channels.find((c) => c.id === "telegram")!;
        expect(tg.health.lastError).toBe("Voice reply: Telegram: Bad Request: chat not found");
      } finally {
        f.restore();
      }
    });
  });
});
