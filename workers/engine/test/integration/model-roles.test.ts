import { env, runInDurableObject } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import { Researcher } from "../../src/agents/researcher";
import type { Hub } from "../../src/agents/hub";
import { recordFallback } from "../../src/models/profiles";

// Which model each kind of work runs on: Settings' roles, a chat's own choice, and the backup.
const OWNER = "owner-roles";
const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, OWNER), (hub: Hub) => fn(hub));
const save = (role: "chat" | "background" | "chat_fallback" | "background_fallback", model: string) =>
  createDb(env.DB)
    .insert(schema.modelProfiles)
    .values({ id: `${OWNER}:${role}`, userId: OWNER, role, label: role, provider: "workers_ai", model, active: true })
    .onConflictDoUpdate({ target: schema.modelProfiles.id, set: { model } });

beforeAll(async () => {
  await createDb(env.DB).insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
  await save("chat", "@cf/test/chat-model");
  await save("chat_fallback", "@cf/test/chat-backup");
});

describe("model roles", () => {
  it("runs a chat on Settings' chat model, or its own choice", async () => {
    await inHub(async (hub) => {
      const c = await hub.createChat({ title: "Models" });
      const chat = await hub.subAgent(Chat, c.id);
      expect(await chat.modelChoice()).toEqual({ choice: "", model: "@cf/test/chat-model" });

      // No background model saved: "background" means the chat model.
      expect(await chat.setModelChoice("background")).toEqual({ choice: "background", model: "@cf/test/chat-model" });
      await save("background", "@cf/test/cheap-model");
      chat.invalidateProfile();
      expect(await chat.modelChoice()).toEqual({ choice: "background", model: "@cf/test/cheap-model" });

      expect(await chat.setModelChoice("wa:@cf/meta/some-model")).toEqual({ choice: "wa:@cf/meta/some-model", model: "@cf/meta/some-model" });
      expect(await chat.setModelChoice("")).toEqual({ choice: "", model: "@cf/test/chat-model" });
    });
  });

  it("runs research on the background model", async () => {
    await inHub(async (hub) => {
      const r = await hub.subAgent(Researcher, "research-roles");
      expect((await r.modelChoice()).model).toBe("@cf/test/cheap-model");
    });
  });

  it("tells /model and /status about the model and its backup", async () => {
    await inHub(async (hub) => {
      const m = await hub.runMessengerCommand("model", "telegram");
      expect(m).toContain("I'm using @cf/test/chat-model.");
      expect(m).toContain("If it fails, @cf/test/chat-backup takes over.");
      expect(await hub.runMessengerCommand("status", "telegram")).toContain("Model: @cf/test/chat-model");
    });
  });

  it("notes a switch to the backup for Settings", async () => {
    await recordFallback(env, OWNER, { chatId: "main", agent: "chat", from: "a", to: "b", reason: "rate limited or over quota (429)" });
    const row = await createDb(env.DB).query.auditLog.findFirst({
      where: and(eq(schema.auditLog.userId, OWNER), eq(schema.auditLog.action, "model.fallback")),
    });
    expect(JSON.parse(row!.detailJson!)).toEqual({ from: "a", to: "b", reason: "rate limited or over quota (429)" });
  });
});
