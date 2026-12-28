import { env } from "cloudflare:test";
import { createDb, memoryTimeline, schema, writeMemoryBlock } from "@nuxpilot/db";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { D1BlockProvider } from "../../src/memory";

// Every change to "About you" and the assistant's notes is kept, so the owner can see and undo it.
const OWNER = "owner-memhist";
const db = () => createDb(env.DB);
const count = async (label: string) =>
  (await db().query.memoryHistory.findMany({ where: and(eq(schema.memoryHistory.userId, OWNER), eq(schema.memoryHistory.label, label)) })).length;

beforeAll(async () => {
  await db().insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
});

describe("memory history", () => {
  it("keeps the text from before history began, records who changed it, and skips no-op writes", async () => {
    // A block written before this feature: no history yet.
    await db().insert(schema.memoryBlocks).values({ userId: OWNER, label: "memory", content: "Likes tea", updatedBy: "model", updatedAt: new Date(Date.now() - 60_000) });

    await new D1BlockProvider(env, OWNER, "memory", "chat-1").set("Likes tea\nHas a dog called Rex");
    expect(await writeMemoryBlock(db(), { userId: OWNER, label: "memory", content: "Likes tea\nHas a dog called Rex", actor: "owner" })).toBe(false);
    await writeMemoryBlock(db(), { userId: OWNER, label: "memory", content: "Likes coffee\nHas a dog called Rex", actor: "owner" });

    const t = (await memoryTimeline(db(), OWNER)).filter((v) => v.label === "memory");
    expect(t.map((v) => [v.actor, v.chatId, v.content])).toEqual([
      ["owner", null, "Likes coffee\nHas a dog called Rex"],
      ["model", "chat-1", "Likes tea\nHas a dog called Rex"],
      ["model", null, "Likes tea"],
    ]);
    // Each version knows the text before it; the oldest has nothing to compare with.
    expect(t.map((v) => v.previous)).toEqual(["Likes tea\nHas a dog called Rex", "Likes tea", null]);
    expect((await new D1BlockProvider(env, OWNER, "memory").get())).toBe("Likes coffee\nHas a dog called Rex");
  });

  it("keeps blocks apart and trims to the newest 200 versions", async () => {
    await new D1BlockProvider(env, OWNER, "notes", "chat-2").set("Use the browser for the bank site");
    // The first change can be undone too: the empty block before it is a version.
    expect((await memoryTimeline(db(), OWNER)).filter((v) => v.label === "notes").map((v) => v.content)).toEqual(["Use the browser for the bank site", ""]);
    for (let i = 0; i < 203; i++) await writeMemoryBlock(db(), { userId: OWNER, label: "notes", content: `note ${i}`, actor: "model" });
    expect(await count("notes")).toBe(200);
    const notes = (await memoryTimeline(db(), OWNER, 500)).filter((v) => v.label === "notes");
    expect(notes[0]!.content).toBe("note 202");
    expect(await count("memory")).toBe(3);
  });
});
