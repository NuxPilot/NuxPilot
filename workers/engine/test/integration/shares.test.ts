import { env, runInDurableObject } from "cloudflare:test";
import { createDb, openShare, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";

// Share links: a frozen, text-only copy of a chat, opened by token, ended by revoke, expiry or
// deleting the chat.
const OWNER = "share-owner";
const db = () => createDb(env.DB);
const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, OWNER), (hub: Hub) => fn(hub));
const say = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text", text }] });

beforeAll(async () => {
  await db().insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
});

describe("share links", () => {
  it("shares the text as it is now, without tool calls, and counts views", async () => {
    const { token, chatId } = await inHub(async (hub) => {
      const c = await hub.createChat({ title: "Boiler service" });
      const chat = await hub.subAgent(Chat, c.id);
      await chat.addMessages([
        say("u1", "user", "When is the boiler due?"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "tool-read_memory", toolCallId: "t1", state: "output-available", input: {}, output: "secret memory text" },
            { type: "text", text: "It is due in **March**." },
          ],
        },
      ] as never);
      const r = await hub.shareChat(c.id, 7);
      expect(r.share).toMatchObject({ chatId: c.id, title: "Boiler service", messages: 2, views: 0 });
      expect(r.share.expiresAt! - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
      // Messages after sharing are not added to the copy.
      await chat.addMessages([say("u2", "user", "Thanks, book it")] as never);
      return { token: r.token, chatId: c.id };
    });

    const copy = await openShare(db(), token);
    expect(copy).toMatchObject({ title: "Boiler service", assistant: expect.any(String), truncated: false });
    expect(copy!.messages).toEqual([
      { role: "user", text: "When is the boiler due?" },
      { role: "assistant", text: "It is due in **March**." },
    ]);
    expect(JSON.stringify(copy)).not.toContain("secret memory text");

    await openShare(db(), token);
    const [listed] = await inHub((hub) => hub.listShares(chatId));
    expect(listed).toMatchObject({ views: 2, lastViewedAt: expect.any(Number) });
    // The link holds the token; the database only its hash.
    const rows = await db().select().from(schema.shares).where(eq(schema.shares.userId, OWNER));
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("ends a link when it is turned off, when it expires, and when the chat is deleted", async () => {
    const { a, b, expiring, chatId } = await inHub(async (hub) => {
      const c = await hub.createChat({ title: "Holiday" });
      await (await hub.subAgent(Chat, c.id)).addMessages([say("u1", "user", "Flights to Lisbon")] as never);
      const a = await hub.shareChat(c.id, null);
      const b = await hub.shareChat(c.id, 30);
      const expiring = await hub.shareChat(c.id, 1);
      expect(a.share.expiresAt).toBeNull();
      expect(await hub.revokeShare(a.share.id)).toBe(true);
      expect(await hub.revokeShare(a.share.id)).toBe(false);
      return { a, b, expiring, chatId: c.id };
    });
    expect(await openShare(db(), a.token)).toBeNull();
    expect(await openShare(db(), b.token)).not.toBeNull();

    await db().update(schema.shares).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.shares.id, expiring.share.id));
    expect(await openShare(db(), expiring.token)).toBeNull();

    await inHub((hub) => hub.deleteChat(chatId));
    expect(await openShare(db(), b.token)).toBeNull();
    expect(await inHub((hub) => hub.listShares(chatId))).toEqual([]);
  });

  it("refuses empty chats, unknown chats, odd expiry choices and junk tokens", async () => {
    await inHub(async (hub) => {
      const c = await hub.createChat({ title: "Empty" });
      await expect(hub.shareChat(c.id, 7)).rejects.toThrow(/nothing in this chat/);
      await expect(hub.shareChat("no-such-chat", 7)).rejects.toThrow(/no longer exists/);
      await (await hub.subAgent(Chat, c.id)).addMessages([say("u1", "user", "hi")] as never);
      await expect(hub.shareChat(c.id, 365)).rejects.toThrow(/1, 7 or 30 days/);
    });
    expect(await openShare(db(), "short")).toBeNull();
    expect(await openShare(db(), "x".repeat(32))).toBeNull();
  });
});
