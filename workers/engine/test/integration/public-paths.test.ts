import { env, runInDurableObject, SELF } from "cloudflare:test";
import { createDb, schema, SETTINGS } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { beforeAll, expect, it } from "vitest";
import type { Hub } from "../../src/agents/hub";

// /messengers/** is the one route the web app forwards with no sign-in. Nothing but a channel's
// webhook may answer there: the hub's own file, import and chat routes must stay out of reach.
const OWNER = "u-public-paths";
const FILE = "/workspace/secret.txt";
const go = (path: string, init?: RequestInit) => SELF.fetch(`http://engine${path}`, init);
const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, OWNER), (hub: Hub) => fn(hub));

beforeAll(async () => {
  const db = createDb(env.DB);
  const valueJson = JSON.stringify(OWNER);
  await db.insert(schema.user).values({ id: OWNER, name: "Owner", email: "public-paths@nuxpilot.test" }).onConflictDoNothing();
  await db.insert(schema.settings).values({ key: SETTINGS.ownerUserId, valueJson }).onConflictDoUpdate({ target: schema.settings.key, set: { valueJson } });
  await inHub((hub) => hub.files.write(FILE, "private"));
});

const PREFIXES = ["/messengers/a/b", "/messengers/telegram/webhook", "/messengers/telegram/x", "/messengers//b", "/messengers/agents/hub"];

it("never serves the hub's own routes", async () => {
  for (const p of PREFIXES) {
    const q = `?path=${encodeURIComponent(FILE)}`;
    for (const [method, route] of [["PUT", "files"], ["DELETE", "files"], ["POST", "blob"], ["POST", "import"], ["POST", "transcribe"], ["GET", "files"], ["GET", "export"]] as const) {
      const res = await go(`${p}/${route}${q}`, { method, ...(method === "GET" ? {} : { body: "x" }) });
      await res.text();
      expect(res.status, `${method} ${p}/${route}`).toBe(404);
    }
  }
  expect(await inHub(async (hub) => new TextDecoder().decode((await hub.files.read(FILE))!))).toBe("private");
});

it("the hub itself refuses its routes on any other path", async () => {
  const hub = await getAgentByName(env.Hub, OWNER);
  const res = await hub.fetch(new Request(`http://engine/messengers/a/b/files?path=${encodeURIComponent(FILE)}`, { method: "DELETE" }));
  await res.text();
  expect(res.status).toBe(404);
  expect(await inHub((h) => h.files.stat(FILE))).toBeTruthy();
});

it("webhook paths take no WebSocket and no other method", async () => {
  for (const method of ["GET", "POST"]) {
    const res = await go("/messengers/telegram/webhook", { method, headers: { upgrade: "websocket" } });
    await res.text();
    expect([res.status, res.webSocket], method).toEqual([405, null]);
  }
  expect((await go("/messengers/telegram/webhook", { method: "PUT", body: "x" })).status).toBe(405);
});

it("unknown channels are refused and leave no trace", async () => {
  for (const id of ["aaaa", "constructor", "email"]) {
    expect((await go(`/messengers/${id}/webhook`, { method: "POST", body: "{}" })).status, id).toBe(404);
    await inHub((hub) => hub.noteWebhook(id, 404));
  }
  await inHub((hub) => hub.noteWebhook("telegram", 401));
  const rows = await inHub((hub) => hub.sql<{ id: string }>`SELECT id FROM channel_status`);
  expect(rows.map((r) => r.id)).toEqual(["telegram"]);
});
