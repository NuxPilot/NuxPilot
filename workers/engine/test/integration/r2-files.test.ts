import { env, runInDurableObject, SELF } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { beforeAll, describe, expect, it } from "vitest";
import type { Hub } from "../../src/agents/hub";
import { readZip } from "../../src/portability/bundle";
import { makePdf } from "../pdf-fixture";

// Bulky files in R2 (src/stored-files.ts), through the Worker's fetch handler and the hub.
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => fn(hub));
const files = (uid: string, path: string) => `http://engine/agents/hub/${uid}/files?path=${encodeURIComponent(path)}`;
const blob = (uid: string, q: string) => `http://engine/agents/hub/${uid}/blob?${q}`;
const keys = async (prefix: string) => (await env.FILES.list({ prefix })).objects.map((o) => o.key);

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]);

beforeAll(async () => {
  await createDb(env.DB).insert(schema.user).values(["r2-bk-a", "r2-bk-b"].map((id) => ({ id, name: id, email: `${id}@nuxpilot.test` }))).onConflictDoNothing();
});

describe("workspace files in R2", () => {
  it("stores an uploaded image in R2 and serves it back at its real size", async () => {
    const put = await SELF.fetch(files("r2-up", "/workspace/pics/cat.png"), { method: "PUT", body: png });
    expect(await put.json()).toMatchObject({ ok: true, size: png.byteLength });
    expect(await keys("u/r2-up/f/")).toHaveLength(1);

    const list = (await (await SELF.fetch(files("r2-up", "/workspace/pics"))).json()) as { entries: { name: string; size: number }[] };
    expect(list.entries).toEqual([expect.objectContaining({ name: "cat.png", size: png.byteLength })]);

    const get = await SELF.fetch(files("r2-up", "/workspace/pics/cat.png"));
    expect(get.headers.get("content-length")).toBe(String(png.byteLength));
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(png);

    // The workspace itself holds only the pointer.
    const raw = await inHub("r2-up", async (hub) => hub.workspace.fs.readFile("/workspace/pics/cat.png", "utf8"));
    expect(raw).toMatch(/^#nuxpilot-r2 /);
  });

  it("keeps text files in the workspace", async () => {
    await SELF.fetch(files("r2-text", "/workspace/notes.md"), { method: "PUT", body: "# hello" });
    expect(await keys("u/r2-text/")).toHaveLength(0);
    expect(await inHub("r2-text", (hub) => hub.workspace.fs.readFile("/workspace/notes.md", "utf8"))).toBe("# hello");
  });

  it("sweeps away a deleted file's object", async () => {
    await SELF.fetch(files("r2-del", "/workspace/a.pdf"), { method: "PUT", body: png });
    const [key] = await keys("u/r2-del/f/");
    expect((await SELF.fetch(files("r2-del", "/workspace/a.pdf"), { method: "DELETE" })).status).toBe(200);
    // Old enough to be past the grace period: sweep as if from the future.
    await inHub("r2-del", (hub) => hub.files.sweep(async () => null, Date.now() + 60 * 60 * 1000));
    expect(await env.FILES.head(key!)).toBeNull();
  });
});

describe("open_file", () => {
  it("gives the model images and documents from R2, and says why when it can't", async () => {
    await inHub("r2-open", async (hub) => {
      await hub.files.write("/workspace/pics/cat.png", png);
      await hub.files.write("/workspace/notes.md", "# notes");
      await hub.files.write("/workspace/song.mp3", png);
      expect(await hub.openStoredFile("/workspace/pics/cat.png")).toEqual({
        path: "/workspace/pics/cat.png",
        name: "cat.png",
        mediaType: "image/png",
        size: png.byteLength,
        data: btoa(String.fromCharCode(...png)),
      });
      expect(await hub.openStoredFile("/workspace/notes.md")).toEqual({ error: expect.stringContaining("use `read`") });
      expect(await hub.openStoredFile("/workspace/song.mp3")).toEqual({ error: expect.stringContaining("audio/mpeg") });
      expect(await hub.openStoredFile("/workspace/missing.pdf")).toEqual({ error: expect.stringContaining("No such file") });
      // A PDF comes back as its text layer, read by pdf.js inside the Worker.
      await hub.files.write("/workspace/report.pdf", makePdf([["Invoice 42 for docs/PLAN.md"], ["Total due: 5.00 USD"]]));
      const report = await hub.openStoredFile("/workspace/report.pdf");
      expect(report).toMatchObject({ path: "/workspace/report.pdf", mediaType: "application/pdf" });
      expect("text" in report && report.text).toBe("[Page 1]\nInvoice 42 for docs/PLAN.md\n\n[Page 2]\nTotal due: 5.00 USD");
      expect("data" in report).toBe(false);
      // A scan has no text layer, and says so (Workers AI, the backup, isn't there in tests).
      await hub.files.write("/workspace/scan.pdf", makePdf([null]));
      expect(await hub.openStoredFile("/workspace/scan.pdf")).toEqual({ error: expect.stringContaining("is a scan or images only") });
      // Not a PDF at all: pdf.js fails, Workers AI is tried, and the error says it couldn't be read.
      await hub.files.write("/workspace/broken.pdf", png);
      expect(await hub.openStoredFile("/workspace/broken.pdf")).toEqual({ error: expect.stringContaining("/workspace/broken.pdf") });
    });
  });
});

describe("file search over PDFs in R2", () => {
  it("indexes a PDF's text layer", async () => {
    await inHub("r2-search", async (hub) => {
      await hub.files.write("/workspace/uploads/lease.pdf", makePdf([["Tenancy agreement for 12 Oak Lane"], ["Deposit: 950 GBP, held by the zebrafish scheme"]]));
      const hits = await hub.searchDocuments("zebrafish", 5);
      expect(hits.map((h) => h.path)).toEqual(["/workspace/uploads/lease.pdf"]);
    });
  });
});

describe("chat images in R2", () => {
  it("uploads, serves, refuses other types, and goes with the chat", async () => {
    const chat = await inHub("r2-img", (hub) => hub.createChat({ title: "Pics" }));
    const up = await SELF.fetch(blob("r2-img", `chat=${chat.id}`), { method: "PUT", body: png, headers: { "content-type": "image/png" } });
    const { url, mediaType } = (await up.json()) as { url: string; mediaType: string };
    expect(url).toMatch(new RegExp(`^r2:c/${chat.id}/[0-9a-f-]+$`));
    expect(mediaType).toBe("image/png");

    const get = await SELF.fetch(blob("r2-img", `key=${encodeURIComponent(url.slice(3))}`));
    expect(get.headers.get("content-type")).toBe("image/png");
    expect(get.headers.get("content-security-policy")).toContain("sandbox");
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(png);

    // Another owner's hub can't see it: keys are per owner.
    expect((await SELF.fetch(blob("r2-other", `key=${encodeURIComponent(url.slice(3))}`))).status).toBe(404);

    const svg = await SELF.fetch(blob("r2-img", `chat=${chat.id}`), { method: "PUT", body: "<svg/>", headers: { "content-type": "image/svg+xml" } });
    expect(svg.status).toBe(415);
    expect((await SELF.fetch(blob("r2-img", "chat=nope"), { method: "PUT", body: png, headers: { "content-type": "image/png" } })).status).toBe(404);
    expect((await SELF.fetch(blob("r2-img", "key=..%2Fx"))).status).toBe(400);

    await inHub("r2-img", (hub) => hub.deleteChat(chat.id));
    expect(await keys(`u/r2-img/c/${chat.id}/`)).toHaveLength(0);
  });

  it("carries chat images and R2 files through a backup into another account", { timeout: 20_000 }, async () => {
    const chatId = await inHub("r2-bk-a", async (hub) => {
      const c = await hub.createChat({ title: "With a picture" });
      await env.FILES.put(`u/r2-bk-a/c/${c.id}/pic1`, png, { httpMetadata: { contentType: "image/png" } });
      const chat = await hub.subAgent((await import("../../src/agents/chat")).Chat, c.id);
      await chat.addMessages([
        { id: "m1", role: "user", parts: [{ type: "text", text: "look" }, { type: "file", mediaType: "image/png", url: `r2:c/${c.id}/pic1` }] },
      ] as never);
      await hub.files.write("/workspace/doc.pdf", png);
      return c.id;
    });
    const zip = new Uint8Array(await (await SELF.fetch("http://engine/agents/hub/r2-bk-a/export")).arrayBuffer());
    const bundle = readZip(zip);
    expect(bundle.chatImages).toEqual([{ key: `c/${chatId}/pic1`, type: "image/png", bytes: png }]);
    expect(bundle.files.find((f) => f.path === "/workspace/doc.pdf")?.bytes).toEqual(png);

    await inHub("r2-bk-b", (hub) => hub.importBundle(bundle));
    const img = await env.FILES.get(`u/r2-bk-b/c/${chatId}/pic1`);
    expect(new Uint8Array(await img!.arrayBuffer())).toEqual(png);
    expect(await keys("u/r2-bk-b/f/")).toHaveLength(1);
    expect(await inHub("r2-bk-b", (hub) => hub.files.read("/workspace/doc.pdf"))).toEqual(png);
  });
});
