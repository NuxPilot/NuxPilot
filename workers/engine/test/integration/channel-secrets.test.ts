import { env, runInDurableObject } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { beforeAll, describe, expect, it } from "vitest";
import type { Hub } from "../../src/agents/hub";
import { channelAad } from "../../src/channels/sealed-config";

// Bot tokens and app secrets in the hub's channel_config are sealed with the credentials key,
// opened at start, and never left in plaintext.
const WA = { accessToken: "EAAG-secret-token-1234", phoneNumberId: "1234567890", appSecret: "app-secret-5678", verifyToken: "vt", account: "+44 7700 900000" };

type Row = { id: string; config_json: string };
const rows = (hub: Hub) =>
  (hub as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec<Row>("SELECT id, config_json FROM channel_config").toArray();

beforeAll(async () => {
  await createDb(env.DB)
    .insert(schema.user)
    .values(["owner-seal", "owner-seal-2"].map((id) => ({ id, name: id, email: `${id}@nuxpilot.test` })))
    .onConflictDoNothing();
});

describe("channel secrets at rest", () => {
  it("seals a plaintext row from before sealing at start, and still mounts the messenger", async () => {
    // Write the row the way earlier versions did, before the hub has started.
    const stub = env.Hub.get(env.Hub.idFromName("owner-seal"));
    await runInDurableObject(stub, (_i, state: DurableObjectState) => {
      state.storage.sql.exec("CREATE TABLE IF NOT EXISTS channel_config (id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL)");
      state.storage.sql.exec("INSERT INTO channel_config (id, config_json, updated_at) VALUES ('whatsapp', ?, 0)", JSON.stringify(WA));
      state.storage.sql.exec("INSERT INTO channel_config (id, config_json, updated_at) VALUES ('notify', ?, 0)", JSON.stringify({ preference: "email" }));
    });

    const hub = await getAgentByName(env.Hub, "owner-seal"); // starts the hub
    await runInDurableObject(hub, async (h: Hub) => {
      const stored = Object.fromEntries(rows(h).map((r) => [r.id, r.config_json]));
      // No secret survives in storage; the row is an envelope.
      for (const v of [WA.accessToken, WA.appSecret, WA.phoneNumberId]) expect(stored.whatsapp).not.toContain(v);
      expect(JSON.parse(stored.whatsapp!)).toEqual({ sealed: { ciphertext: expect.any(String), iv: expect.any(String), keyVersion: 1 } });
      // Nothing secret in notify: it stays plain.
      expect(JSON.parse(stored.notify!)).toEqual({ preference: "email" });
      // Still connected.
      expect(Object.keys(h.getMessengers())).toContain("whatsapp");
      const overview = await h.channelsOverview();
      expect(JSON.stringify(overview)).toContain(WA.account);
      expect(JSON.stringify(overview)).not.toContain(WA.accessToken);
    });
  });

  it("treats a row sealed for another user as not connected, without failing the start", async () => {
    const sealed = await runInDurableObject(await getAgentByName(env.Hub, "owner-seal"), (h: Hub) =>
      rows(h).find((r) => r.id === "whatsapp")!.config_json,
    );
    // Copied into another hub: the AAD names owner-seal, so it won't open as owner-seal-2.
    expect(channelAad("owner-seal", "whatsapp")).not.toBe(channelAad("owner-seal-2", "whatsapp"));
    const stub = env.Hub.get(env.Hub.idFromName("owner-seal-2"));
    await runInDurableObject(stub, (_i, state: DurableObjectState) => {
      state.storage.sql.exec("CREATE TABLE IF NOT EXISTS channel_config (id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL)");
      state.storage.sql.exec("INSERT INTO channel_config (id, config_json, updated_at) VALUES ('whatsapp', ?, 0)", sealed);
    });
    const hub = await getAgentByName(env.Hub, "owner-seal-2");
    await runInDurableObject(hub, (h: Hub) => {
      expect(Object.keys(h.getMessengers())).not.toContain("whatsapp");
    });
  });
});
