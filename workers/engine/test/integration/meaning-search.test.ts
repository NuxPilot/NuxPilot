import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";
import type { Embedder } from "../../src/vectors";

// Search by meaning: a fake embedder where synonyms share a direction, so "holiday" finds "vacation".
const CONCEPTS = [["holiday", "vacation", "trip", "flights"], ["boiler", "heating", "radiator"], ["car", "vehicle", "garage"]];
const fakeEmbedder: Embedder = async (texts) =>
  texts.map((t) => {
    const v = new Array(8).fill(0);
    for (const w of t.toLowerCase().match(/[a-z]+/g) ?? []) {
      const c = CONCEPTS.findIndex((words) => words.includes(w));
      if (c >= 0) v[c] += 1;
    }
    v[7] = 0.2; // a little shared noise, so unrelated texts score low but not zero
    return v;
  });
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => {
    hub.vectors.embedder = fakeEmbedder;
    return fn(hub);
  });
const say = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text", text }] });
const vecCount = (hub: Hub, kind: string) =>
  (hub as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM vec WHERE kind = ?", kind).one().n;

describe("search by meaning", () => {
  it("finds chats that share no words with the question, and says so", async () => {
    await inHub("ms-chats", async (hub) => {
      const c = await hub.createChat({ title: "Summer" });
      await (await hub.subAgent(Chat, c.id)).addMessages([say("u1", "user", "Book the vacation flights for August"), say("a1", "assistant", "Done, Lisbon it is.")] as never);
      const other = await hub.createChat({ title: "House" });
      await (await hub.subAgent(Chat, other.id)).addMessages([say("u2", "user", "The radiator in the hall is cold")] as never);

      // Before embedding: words only, and "holiday" is not in any message.
      expect(await hub.searchChats("holiday plans")).toEqual([]);
      await hub.indexForSearch();
      expect(hub.vectors.stats()).toMatchObject({ enabled: true, chats: 3, pending: 0 });

      const hits = await hub.searchChats("holiday plans");
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ chatId: c.id, messageId: "u1", how: "meaning" });
      // Words and meaning together: the word match on "heating" isn't there, the meaning is.
      expect((await hub.searchChats("heating"))[0]).toMatchObject({ chatId: other.id, how: "meaning" });
      // A word match that is also a meaning match.
      expect((await hub.searchChats("radiator"))[0]).toMatchObject({ chatId: other.id, how: "both" });
    });
  });

  it("drops vectors with their text, so a deleted chat is never found again", async () => {
    await inHub("ms-delete", async (hub) => {
      const c = await hub.createChat({ title: "Car" });
      await (await hub.subAgent(Chat, c.id)).addMessages([say("u1", "user", "The vehicle needs a service at the garage")] as never);
      await hub.indexForSearch();
      expect(vecCount(hub, "chat")).toBe(1);
      await hub.deleteChat(c.id);
      expect(vecCount(hub, "chat")).toBe(0);
      expect(await hub.searchChats("car")).toEqual([]);
    });
  });

  it("finds files by meaning, and forgets a file's vectors when it changes", async () => {
    await inHub("ms-files", async (hub) => {
      const fs = hub.workspace.fs;
      await fs.mkdir("/workspace/notes", { recursive: true });
      await fs.writeFile("/workspace/notes/house.md", new TextEncoder().encode("The boiler service is due in March."));
      await hub.reindexDocuments();
      await hub.indexForSearch();
      const hits = await hub.searchDocuments("heating");
      expect(hits[0]).toMatchObject({ path: "/workspace/notes/house.md", how: "meaning" });

      await fs.writeFile("/workspace/notes/house.md", new TextEncoder().encode("Shopping list: milk, bread."));
      await hub.reindexDocuments();
      expect(vecCount(hub, "doc")).toBe(0);
      expect(await hub.searchDocuments("heating")).toEqual([]);
    });
  });
});
