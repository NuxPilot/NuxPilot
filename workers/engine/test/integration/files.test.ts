import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// The engine's files API, through the Worker's real fetch handler and the hub Durable Object.
const base = (uid = "owner-1") => `http://engine/agents/hub/${uid}/files`;
const at = (path: string, uid?: string) => `${base(uid)}?path=${encodeURIComponent(path)}`;

describe("files API", () => {
  it("uploads, lists, downloads and deletes", async () => {
    const put = await SELF.fetch(at("/workspace/notes/a.txt"), { method: "PUT", body: "hello" });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ ok: true, path: "/workspace/notes/a.txt", size: 5 });

    const list = (await (await SELF.fetch(at("/workspace/notes"))).json()) as { entries: { name: string; dir: boolean }[] };
    expect(list.entries).toEqual([expect.objectContaining({ name: "a.txt", dir: false })]);

    const get = await SELF.fetch(at("/workspace/notes/a.txt"));
    expect(get.status).toBe(200);
    expect(get.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(get.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new TextDecoder().decode(await get.arrayBuffer())).toBe("hello");

    expect((await SELF.fetch(at("/workspace/notes/a.txt"), { method: "DELETE" })).status).toBe(200);
    expect((await SELF.fetch(at("/workspace/notes/a.txt"))).status).toBe(404);
  });

  it("keeps paths inside /workspace", async () => {
    await SELF.fetch(at("/workspace/etc/passwd"), { method: "PUT", body: "inside" });
    // ../ is clamped: this reads /workspace/etc/passwd, never the real root.
    const res = await SELF.fetch(at("/workspace/../../etc/passwd"));
    expect(new TextDecoder().decode(await res.arrayBuffer())).toBe("inside");
  });

  it("makes a folder, but not over something that is there", async () => {
    expect((await SELF.fetch(at("/workspace/trips/2027"), { method: "POST" })).status).toBe(200);
    const list = (await (await SELF.fetch(at("/workspace/trips"))).json()) as { entries: { name: string; dir: boolean }[] };
    expect(list.entries).toEqual([expect.objectContaining({ name: "2027", dir: true })]);
    expect((await SELF.fetch(at("/workspace/trips"), { method: "POST" })).status).toBe(409);
  });

  it("refuses to delete the workspace root", async () => {
    const res = await SELF.fetch(at("/workspace"), { method: "DELETE" });
    expect(res.status).toBe(400);
  });

  it("gives each user their own workspace", async () => {
    await SELF.fetch(at("/workspace/secret.txt", "owner-1"), { method: "PUT", body: "mine" });
    expect((await SELF.fetch(at("/workspace/secret.txt", "someone-else"))).status).toBe(404);
  });
});

describe("messenger webhooks", () => {
  it("answer 503 until an owner has signed up", async () => {
    const res = await SELF.fetch("http://engine/messengers/telegram/webhook", { method: "POST", body: "{}" });
    expect(res.status).toBe(503);
  });
});
