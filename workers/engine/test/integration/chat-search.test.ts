import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";

// search_chats / read_chat: the hub copies chats' text into an FTS index when they change.
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => fn(hub));
const say = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text", text }] });
/** What a turn does to the registry: the chat's last activity moves on. */
const touch = (hub: Hub, id: string) =>
  (hub as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec("UPDATE chat_meta SET updated_at = updated_at + 1000 WHERE id = ?", id);

describe("searching past chats", () => {
  it("finds messages in other chats, by word form, with title and ids, and not in the asking chat", async () => {
    await inHub("cs-find", async (hub) => {
      const boiler = await hub.createChat({ title: "Boiler service" });
      await (await hub.subAgent(Chat, boiler.id)).addMessages([
        say("u1", "user", "The boiler engineer is coming on Friday."),
        say("a1", "assistant", "Noted. Ask them about the pressure valve while they're planning the service."),
      ] as never);
      const other = await hub.createChat({ title: "Holiday" });
      await (await hub.subAgent(Chat, other.id)).addMessages([say("u2", "user", "Flights to Lisbon in May")] as never);

      const hits = await hub.searchChats("plan pressure", 8, "main");
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ chatId: boiler.id, title: "Boiler service", role: "assistant", messageId: "a1", archived: false });
      expect(hits[0]!.snippet).toContain("«pressure»");
      expect(hits[0]!.day).toMatch(/^\w+day \d{1,2} \w+ \d{4}$/);

      // The asking chat is left out; everything else is found.
      expect(await hub.searchChats("Lisbon", 8, other.id)).toEqual([]);
      expect((await hub.searchChats("Lisbon", 8, "main"))[0]!.chatId).toBe(other.id);
      expect(await hub.searchChats("   ", 8)).toEqual([]);
    });
  });

  it("keeps up with new, edited and deleted messages and deleted chats", async () => {
    await inHub("cs-sync", async (hub) => {
      const c = await hub.createChat({ title: "Garden" });
      const chat = await hub.subAgent(Chat, c.id);
      await chat.addMessages([say("u1", "user", "Plant tulips in October")] as never);
      expect(await hub.searchChats("tulips")).toHaveLength(1);

      // A later message shows up once the chat has moved on.
      await chat.addMessages([say("u2", "user", "And daffodils too")] as never);
      expect(await hub.searchChats("daffodils")).toHaveLength(0);
      touch(hub, c.id);
      expect(await hub.searchChats("daffodils")).toHaveLength(1);

      // A cleared chat loses its rows at its next sync.
      await chat.clearMessages();
      touch(hub, c.id);
      expect(await hub.searchChats("tulips")).toHaveLength(0);

      await chat.addMessages([say("u3", "user", "Crocus bulbs")] as never);
      touch(hub, c.id);
      expect(await hub.searchChats("crocus")).toHaveLength(1);
      await hub.deleteChat(c.id);
      expect(await hub.searchChats("crocus")).toHaveLength(0);
      expect(hub.chatIndex.stats()).toEqual({ chats: expect.any(Number), messages: 0 });
    });
  });

  it("reads the messages around a match, or the end of the chat", async () => {
    await inHub("cs-read", async (hub) => {
      const c = await hub.createChat({ title: "Long one" });
      const msgs = Array.from({ length: 20 }, (_, i) => say(`m${i}`, i % 2 ? "assistant" : "user", `message number ${i}`));
      await (await hub.subAgent(Chat, c.id)).addMessages(msgs as never);

      const around = await hub.readChat(c.id, "m10");
      expect(around).toContain('Chat "Long one", messages 7–15 of 20');
      expect(around).toContain("Owner (the match): message number 10");
      expect(around).not.toContain("message number 5\n");

      const end = await hub.readChat(c.id, null);
      expect(end).toContain("messages 13–20 of 20");
      expect(await hub.readChat(c.id, "gone")).toContain("that message is no longer in the chat");
      expect(await hub.readChat("nope", null)).toMatch(/no chat with that id/);
    });
  });
});
