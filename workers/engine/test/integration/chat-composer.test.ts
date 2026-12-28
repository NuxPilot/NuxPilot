import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";

// The web chat's edit and resend (a new branch; nothing deleted) and its mic (speech to text).
const NAME = "owner-composer";
const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, NAME), (hub: Hub) => fn(hub));
const say = (id: string, role: "user" | "assistant", text: string, metadata?: object) => ({ id, role, parts: [{ type: "text", text }], ...(metadata ? { metadata } : {}) });

describe("edit and resend", () => {
  it("puts the edited question beside the original, keeping images and dropping the messenger context", async () => {
    await inHub(async (hub) => {
      const { id } = await hub.createChat();
      const chat = await hub.subAgent(Chat, id);
      await chat.addMessages([
        { ...say("u1", "user", "Plan a trip to Rome", { messenger: { messengerId: "telegram" } }), parts: [{ type: "file", mediaType: "image/png", url: "r2:c/x/1" }, { type: "text", text: "Plan a trip to Rome" }] },
        say("a1", "assistant", "Rome it is"),
      ] as never);

      expect(await chat.editMessage("a1", "nope")).toBeNull(); // only your own messages
      expect(await chat.editMessage("u1", "   ")).toBeNull();
      const edited = await chat.editMessage("u1", "Plan a trip to Lisbon");
      expect(edited).toMatchObject({ role: "user", metadata: { editedFrom: "u1" } });
      expect(edited!.parts).toEqual([{ type: "file", mediaType: "image/png", url: "r2:c/x/1" }, { type: "text", text: "Plan a trip to Lisbon" }]);
      expect((edited!.metadata as Record<string, unknown>).messenger).toBeUndefined();

      // The chat now follows the edit (the original and its reply stay stored, on the other branch).
      expect((await chat.getMessages()).map((m) => m.id)).toEqual([edited!.id]);
    });
  });
});

describe("reply versions", () => {
  it("shows the chosen reply in the chat list too", async () => {
    await inHub(async (hub) => {
      const { id } = await hub.createChat();
      const chat = await hub.subAgent(Chat, id);
      await chat.addMessages([say("q1", "user", "Tea or coffee?"), say("r1", "assistant", "Tea, clearly")] as never);
      await chat.addMessages([say("r2", "assistant", "Coffee, clearly")] as never, { parentId: "q1" });
      await hub.recordChatTurn(id, { preview: "Coffee, clearly", firstUserText: "Tea or coffee?" });
      const preview = () => hub.state.chats.find((c) => c.id === id)?.preview;
      expect(preview()).toBe("Coffee, clearly");

      expect(await chat.useReplyVersion("r1")).toBe(true);
      expect(preview()).toBe("Tea, clearly");
    });
  });
});

describe("mic", () => {
  const post = (hub: Hub, body: BodyInit | null, type: string) =>
    hub.onRequest(new Request(`https://x/agents/hub/${NAME}/transcribe`, { method: "POST", body, headers: { "content-type": type } }));

  it("turns a recording into text, and explains what it can't take", async () => {
    await inHub(async (hub) => {
      const heard: number[] = [];
      hub.transcriber = async (audio) => (heard.push(audio.byteLength), "  remind me to call Sam  ");
      const ok = await post(hub, new Uint8Array([1, 2, 3, 4]), "audio/webm;codecs=opus");
      expect(await ok.json()).toEqual({ text: "remind me to call Sam" });
      expect(heard).toEqual([4]);

      expect((await post(hub, "hello", "text/plain")).status).toBe(415);
      expect((await post(hub, new Uint8Array(), "audio/webm")).status).toBe(400);
      hub.transcriber = async () => {
        throw new Error("boom");
      };
      const failed = await post(hub, new Uint8Array([1]), "audio/mp4");
      expect(failed.status).toBe(502);
      expect(((await failed.json()) as { error: string }).error).toContain("Try again, or type it");
    });
  });
});
