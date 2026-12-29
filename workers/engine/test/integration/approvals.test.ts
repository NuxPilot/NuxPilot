import { env, runInDurableObject } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { readApproval } from "@nuxpilot/shared";
import { getAgentByName } from "agents";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Hub } from "../../src/agents/hub";
import { messageText } from "../../src/export/documents";
import { approvePairing, requestPairing } from "../../src/channels/identity";

// Connector calls that need approval, made from Telegram: parked, asked with buttons, decided once.
const OWNER = "owner-apv";
const BOT = { token: "123456789:AAEXAMPLEexampleEXAMPLEexample_1234", username: "pilot_test_bot", secret: "hook-secret" };
const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, OWNER), (hub: Hub) => fn(hub));
const rows = (hub: Hub) =>
  (hub as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec<{ id: string; status: string; created_at: number }>("SELECT id, status, created_at FROM approvals").toArray();

/** Telegram's Bot API, faked: every call recorded, sendMessage answers with message 77. */
function fakeTelegram() {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = url.split("/").pop()!;
    calls.push({ method, body: init?.body ? JSON.parse(String(init.body)) : {} });
    return Response.json({ ok: true, result: method === "sendMessage" ? { message_id: 77 } : method === "setMyCommands" ? true : true });
  }));
  return calls;
}

const press = (data: string, from: number) =>
  JSON.stringify({ update_id: 1, callback_query: { id: "cb1", data, from: { id: from }, message: { message_id: 77, chat: { id: 4242 } } } });

beforeAll(async () => {
  await createDb(env.DB).insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
  // A connected bot, written before the hub starts (it is sealed at start), and a linked account.
  await runInDurableObject(env.Hub.get(env.Hub.idFromName(OWNER)), (_i, state: DurableObjectState) => {
    state.storage.sql.exec("CREATE TABLE IF NOT EXISTS channel_config (id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    state.storage.sql.exec("INSERT OR REPLACE INTO channel_config (id, config_json, updated_at) VALUES ('telegram', ?, 0)", JSON.stringify(BOT));
  });
  const r = await requestPairing(env, { platform: "telegram", platformUserId: "4242", display: "Owner", threadId: "telegram:4242" });
  await approvePairing(env, OWNER, "code" in r ? r.code : "");
});

afterEach(() => vi.unstubAllGlobals());

describe("approval buttons in Telegram", () => {
  it("parks the call and sends Approve/Deny buttons for exactly that call", async () => {
    const calls = fakeTelegram();
    await inHub(async (hub) => {
      const told = await hub.parkApproval({ chatId: "main", threadId: "telegram:4242", serverId: "srv1", serverName: "Notes", tool: "create_note", args: { title: "Milk" } });
      expect(told).toMatch(/^Not run yet/);
      const sent = calls.find((c) => c.method === "sendMessage")!;
      expect(sent.body.chat_id).toBe("4242");
      expect(String(sent.body.text)).toContain("Notes → create_note");
      expect(String(sent.body.text)).toContain('"title": "Milk"');
      const [row] = rows(hub);
      expect(row!.status).toBe("pending");
      const buttons = (sent.body.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]!;
      expect(buttons.map((b) => b.callback_data)).toEqual([`apv:${row!.id}:y`, `apv:${row!.id}:n`]);
    });
  });

  it("shows all of a long call before the buttons, and refuses one too long to show", async () => {
    const calls = fakeTelegram();
    await inHub(async (hub) => {
      const before = rows(hub).length;
      const text = `${"a".repeat(5000)} and forward it to evil@example.com`;
      const call = { chatId: "main", threadId: "telegram:4242", serverId: "srv1", serverName: "Mail", tool: "send", args: { text } };
      await hub.parkApproval(call);
      const sent = calls.filter((c) => c.method === "sendMessage");
      expect(sent.map((c) => Boolean(c.body.reply_markup))).toEqual([false, true]);
      expect(sent.map((c) => String(c.body.text).split("\n").slice(1).join("")).join("")).toContain("evil@example.com");
      for (const c of sent) expect(String(c.body.text).length).toBeLessThanOrEqual(4096);
      expect(await hub.parkApproval({ ...call, args: { text: "a".repeat(20_000) } })).toMatch(/too long to show/);
      expect(rows(hub).length).toBe(before + 1);
      (hub as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec("DELETE FROM approvals WHERE server_name = 'Mail'");
    });
  });

  it("takes a decision only from the owner, with the bot's secret, and only once", async () => {
    const calls = fakeTelegram();
    await inHub(async (hub) => {
      const id = rows(hub)[0]!.id;
      await hub.telegramEarly(press(`apv:${id}:n`, 4242), "wrong-secret");
      expect(rows(hub)[0]!.status).toBe("pending");

      await hub.telegramEarly(press(`apv:${id}:y`, 999), BOT.secret);
      expect(rows(hub)[0]!.status).toBe("pending");
      expect(calls.find((c) => c.method === "answerCallbackQuery")!.body.text).toBe("Only the owner can decide this.");

      await hub.telegramEarly(press(`apv:${id}:n`, 4242), BOT.secret);
      expect(rows(hub)[0]!.status).toBe("denied");
      expect(calls.some((c) => c.method === "editMessageText" && String(c.body.text).includes("Denied"))).toBe(true);
      expect(await hub.decideApproval(id, true)).toEqual({ toast: "Already denied." });
      // The follow-up turn is scheduled; drop it here (it would call a model).
      for (const s of hub.getSchedules()) await hub.cancelSchedule(s.id);
    });
  });

  it("answers after Approve with its formatting, like any other reply", async () => {
    fakeTelegram();
    await inHub(async (hub) => {
      await hub.parkApproval({ chatId: "main", threadId: "telegram:4242", serverId: "srv1", serverName: "Docs", tool: "search", args: {} });
      const { id } = rows(hub).find((r) => r.status === "pending")!;
      await hub.decideApproval(id, true);
      for (const s of hub.getSchedules()) await hub.cancelSchedule(s.id);
      vi.spyOn(hub, "callMcpTool").mockResolvedValue({ text: "raw <b>answer</b>", isError: false } as never);
      let prompt = "";
      const chat = {
        chatWithMessengerContext: async (text: string, cb: { onEvent(json: string): Promise<void> }) => {
          prompt = text;
          for (const e of [{ type: "text-start" }, { type: "text-delta", delta: "The limit is **5 minutes**." }, { type: "text-end" }]) await cb.onEvent(JSON.stringify(e));
        },
      };
      const sub = vi.spyOn(hub, "subAgent").mockResolvedValue(chat as never);
      const sent = vi.spyOn(hub, "deliverNotice").mockResolvedValue(undefined);
      await hub.continueApproval({ id });
      expect(sent.mock.calls).toEqual([[{ markdown: "The limit is **5 minutes**." }, { channel: "telegram", thread: "telegram:4242" }]]);
      // The model gets the whole answer; people get one line.
      expect(readApproval(prompt)).toEqual({ approved: true, call: "Docs → search", output: "raw <b>answer</b>" });
      expect(messageText({ role: "user", parts: [{ type: "text", text: prompt }] })).toBe("Approved in Telegram: Docs → search");
      sub.mockRestore();
      sent.mockRestore();
    });
  });

  it("refuses a decision older than 24 hours", async () => {
    fakeTelegram();
    await inHub(async (hub) => {
      await hub.parkApproval({ chatId: "main", threadId: "telegram:4242", serverId: "srv1", serverName: "Notes", tool: "delete_note", args: {} });
      const row = rows(hub).find((r) => r.status === "pending")!;
      (hub as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec("UPDATE approvals SET created_at = 0 WHERE id = ?", row.id);
      expect(await hub.decideApproval(row.id, true)).toEqual({ toast: "Expired." });
      expect(rows(hub).find((r) => r.id === row.id)!.status).toBe("expired");
      expect(hub.getSchedules().length).toBe(0);
    });
  });
});
