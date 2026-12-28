import { env, runInDurableObject } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { beforeAll, describe, expect, it } from "vitest";
import type { Hub } from "../../src/agents/hub";
import { b64url, fromB64url } from "../../src/push";

// Push notifications on the hub: VAPID keys made once and kept, devices saved, every notice
// pushed (encrypted in the Workers runtime), and unsubscribed devices dropped.
const OWNER = "owner-push";
const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, OWNER), (hub: Hub) => fn(hub));

/** A browser's subscription keys: a real P-256 key and a 16-byte auth secret. */
async function browserKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  return { p256dh: b64url((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer), auth: b64url(crypto.getRandomValues(new Uint8Array(16))) };
}

beforeAll(async () => {
  await createDb(env.DB).insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
});

describe("push notifications", () => {
  it("keeps one VAPID key, saves devices, pushes notices and drops devices that are gone", async () => {
    await inHub(async (hub) => {
      const key = await hub.pushPublicKey();
      expect(fromB64url(key)).toHaveLength(65);
      expect(await hub.pushPublicKey()).toBe(key);

      await expect(hub.savePushSubscription({ endpoint: "http://insecure.example/x", keys: await browserKeys() }, "Bad")).rejects.toThrow(/unusable/);
      await hub.savePushSubscription({ endpoint: "https://push.example/phone", keys: await browserKeys() }, "Phone · Chrome");
      const devices = await hub.savePushSubscription({ endpoint: "https://push.example/laptop", keys: await browserKeys() }, "Laptop · Firefox");
      expect(devices.map((d) => d.label)).toEqual(["Phone · Chrome", "Laptop · Firefox"]);

      const posts: { url: string; headers: Record<string, string>; bytes: number }[] = [];
      hub.pushFetch = async (url, init) => {
        posts.push({ url, headers: init!.headers as Record<string, string>, bytes: (init!.body as Uint8Array).length });
        return new Response(null, { status: url.endsWith("/laptop") ? 410 : 201 });
      };
      const result = await hub.notifyOwner("**Reminder:** water the plants");
      expect(result.pushed).toBe(1);
      expect(posts.map((p) => p.url).sort()).toEqual(["https://push.example/laptop", "https://push.example/phone"]);
      expect(posts[0]!.headers.authorization).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${key}$`));
      expect(posts[0]!.bytes).toBeGreaterThan(100);
      // The laptop unsubscribed (410): it is gone; the phone is marked as working.
      const after = await hub.listPushDevices();
      expect(after.map((d) => d.label)).toEqual(["Phone · Chrome"]);
      expect(after[0]!.lastOkAt).toBeGreaterThan(0);

      const test = await hub.sendTestPush();
      expect(test.sent).toBe(1);
      expect(await hub.removePushSubscription(after[0]!.id)).toEqual([]);
    });
  });
});
