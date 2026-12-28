import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import {
  belongsInR2,
  chatImageKey,
  chatImageKeys,
  type FilesWorkspace,
  parsePointer,
  pointerText,
  StoredFiles,
  withChatImages,
} from "../src/stored-files";

// ---- In-memory stand-ins for the workspace and an R2 bucket --------------------------------

function fakeWorkspace() {
  const files = new Map<string, { bytes: Uint8Array; mtime: number }>();
  const dirs = new Set<string>(["/"]);
  let clock = 1;
  const stream = (b: Uint8Array) => new Response(b).body!;
  const fs = {
    async stat(path: string) {
      const f = files.get(path);
      if (f) return { name: path, inode: 0, mode: 0, mtime: f.mtime, size: f.bytes.byteLength, isFile: true, isDirectory: false, isSymbolicLink: false };
      if (dirs.has(path)) return { name: path, inode: 0, mode: 0, mtime: 0, size: 0, isFile: false, isDirectory: true, isSymbolicLink: false };
      throw new Error("ENOENT");
    },
    async readdir(dir: string) {
      if (!dirs.has(dir)) throw new Error("ENOTDIR");
      const prefix = dir === "/" ? "/" : `${dir}/`;
      const names = new Set<string>();
      for (const p of [...files.keys(), ...dirs]) if (p.startsWith(prefix) && p !== dir) names.add(p.slice(prefix.length).split("/")[0]!);
      return [...names].map((name) => {
        const p = `${prefix}${name}`;
        const f = files.get(p);
        return { name, parentPath: dir, size: f?.bytes.byteLength ?? 0, mtime: f?.mtime ?? 0, isFile: Boolean(f), isDirectory: !f, isSymbolicLink: false };
      });
    },
    async readFile(path: string, encoding?: "utf8") {
      const f = files.get(path);
      if (!f) throw new Error("ENOENT");
      return encoding === "utf8" ? new TextDecoder().decode(f.bytes) : stream(f.bytes);
    },
    async writeFile(path: string, content: string | Uint8Array) {
      files.set(path, { bytes: typeof content === "string" ? new TextEncoder().encode(content) : content, mtime: clock++ });
    },
    async mkdir(path: string) {
      const parts = path.split("/").filter(Boolean);
      for (let i = 1; i <= parts.length; i++) dirs.add(`/${parts.slice(0, i).join("/")}`);
    },
    async rm(path: string) {
      files.delete(path);
      for (const p of [...files.keys()]) if (p.startsWith(`${path}/`)) files.delete(p);
      for (const d of [...dirs]) if (d === path || d.startsWith(`${path}/`)) dirs.delete(d);
    },
  };
  return { workspace: { fs } as unknown as FilesWorkspace, files };
}

function fakeBucket() {
  const objects = new Map<string, { bytes: Uint8Array; type?: string; uploaded: Date }>();
  let now = Date.now();
  const bucket = {
    async put(key: string, bytes: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, { bytes, type: opts?.httpMetadata?.contentType, uploaded: new Date(now) });
    },
    async get(key: string) {
      const o = objects.get(key);
      return o ? { body: new Response(o.bytes).body!, size: o.bytes.byteLength, httpMetadata: { contentType: o.type } } : null;
    },
    async list({ prefix }: { prefix: string }) {
      return { objects: [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, uploaded: o.uploaded })), truncated: false };
    },
    async delete(keys: string | string[]) {
      for (const k of [keys].flat()) objects.delete(k);
    },
  };
  return { bucket: bucket as unknown as R2Bucket, objects, advance: (ms: number) => (now += ms) };
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const HOUR = 60 * 60 * 1000;

describe("what goes to R2", () => {
  it("sends images, PDFs, Office files and large unknown files; keeps text", () => {
    expect(belongsInR2("/workspace/a.png", 10)).toBe(true);
    expect(belongsInR2("/workspace/a.PDF", 10)).toBe(true);
    expect(belongsInR2("/workspace/a.docx", 10)).toBe(true);
    expect(belongsInR2("/workspace/a.md", 50 * 1024 * 1024)).toBe(false);
    expect(belongsInR2("/workspace/a.csv", 50 * 1024 * 1024)).toBe(false);
    expect(belongsInR2("/workspace/a.svg", 10)).toBe(false);
    expect(belongsInR2("/workspace/blob", 100)).toBe(false);
    expect(belongsInR2("/workspace/blob", 2 * 1024 * 1024)).toBe(true);
  });

  it("round-trips a pointer, and ignores files that only look like one", () => {
    const p = { key: "u/x/f/1", size: 1234, type: "application/pdf" };
    expect(parsePointer(pointerText(p, "a.pdf"))).toEqual(p);
    expect(parsePointer("#nuxpilot-r2 not json\n")).toBeNull();
    expect(parsePointer("hello")).toBeNull();
  });
});

describe("StoredFiles", () => {
  it("writes bulky files to R2 behind a pointer, and reads them back", async () => {
    const { workspace, files } = fakeWorkspace();
    const { bucket, objects } = fakeBucket();
    const store = new StoredFiles(workspace, bucket, "owner");

    expect(await store.write("/workspace/pics/cat.png", png)).toEqual({ size: png.byteLength, inR2: true });
    expect(await store.write("/workspace/notes.md", "# hi")).toEqual({ size: 4, inR2: false });

    expect(objects.size).toBe(1);
    const [key, obj] = [...objects][0]!;
    expect(key).toMatch(/^u\/owner\/f\//);
    expect(obj.type).toBe("image/png");
    expect(text(files.get("/workspace/pics/cat.png")!.bytes)).toMatch(/^#nuxpilot-r2 .*\nThis is a placeholder: "cat.png"/);

    expect(await store.read("/workspace/pics/cat.png")).toEqual(png);
    expect(await store.readText("/workspace/notes.md")).toBe("# hi");
    expect(await store.stat("/workspace/pics/cat.png")).toMatchObject({ size: png.byteLength, isFile: true, pointer: { key } });
    expect((await store.readdir("/workspace/pics"))[0]).toMatchObject({ name: "cat.png", size: png.byteLength });
  });

  it("keeps everything in the workspace without a bucket", async () => {
    const { workspace, files } = fakeWorkspace();
    const store = new StoredFiles(workspace, undefined, "owner");
    await store.write("/workspace/cat.png", png);
    expect(files.get("/workspace/cat.png")!.bytes).toEqual(png);
    expect(await store.read("/workspace/cat.png")).toEqual(png);
  });

  it("follows a pointer the assistant copied, and reports a deleted file's objects", async () => {
    const { workspace, files } = fakeWorkspace();
    const { bucket } = fakeBucket();
    const store = new StoredFiles(workspace, bucket, "owner");
    await store.write("/workspace/a/cat.png", png);
    await workspace.fs.mkdir("/workspace/b", { recursive: true });
    await workspace.fs.writeFile("/workspace/b/copy.png", files.get("/workspace/a/cat.png")!.bytes);
    expect(await store.read("/workspace/b/copy.png")).toEqual(png);

    expect(await store.remove("/workspace/a")).toEqual({ hadObjects: true });
    expect(await store.remove("/workspace/nothing")).toEqual({ hadObjects: false });
  });

  it("sweeps: moves bulky files the assistant wrote, removes objects nothing names", async () => {
    const { workspace, files } = fakeWorkspace();
    const { bucket, objects, advance } = fakeBucket();
    const store = new StoredFiles(workspace, bucket, "owner");

    await store.write("/workspace/keep.pdf", png);
    await store.write("/workspace/gone.pdf", png);
    await store.remove("/workspace/gone.pdf");
    // The assistant saved a chart itself: straight into the workspace.
    await workspace.fs.mkdir("/workspace/charts", { recursive: true });
    await workspace.fs.writeFile("/workspace/charts/c.png", png);
    // Chat images: one still in a chat, one from a cleared chat, one from a deleted chat.
    await bucket.put("u/owner/c/chat1/used", png);
    await bucket.put("u/owner/c/chat1/cleared", png);
    await bucket.put("u/owner/c/old/x", png);
    // Another owner's objects are never touched.
    await bucket.put("u/other/f/zzz", png);

    // Within the grace period nothing is deleted (an upload's pointer may not be written yet).
    const refs = async (chatId: string) => (chatId === "chat1" ? new Set(["c/chat1/used"]) : null);
    expect(await store.sweep(refs, Date.now())).toEqual({ moved: 1, removed: 0 });
    expect(text(files.get("/workspace/charts/c.png")!.bytes)).toMatch(/^#nuxpilot-r2 /);
    expect(await store.read("/workspace/charts/c.png")).toEqual(png);

    advance(HOUR);
    expect(await store.sweep(refs, Date.now() + 2 * HOUR)).toEqual({ moved: 0, removed: 3 });
    expect(objects.has("u/owner/c/chat1/used")).toBe(true);
    expect(objects.has("u/owner/c/chat1/cleared")).toBe(false);
    expect(objects.has("u/owner/c/old/x")).toBe(false);
    expect(objects.has("u/other/f/zzz")).toBe(true);
    // What is left: the two live pointers' objects, the chat image in use, and the other owner's.
    expect([...objects.keys()].filter((k) => k.startsWith("u/owner/f/"))).toHaveLength(2);
    expect(await store.read("/workspace/keep.pdf")).toEqual(png);
  });
});

describe("chat images", () => {
  it("parses r2: keys strictly", () => {
    expect(chatImageKey("r2:c/main/1234-abcd")).toBe("c/main/1234-abcd");
    expect(chatImageKey(new URL("r2:c/main/abc"))).toBe("c/main/abc");
    expect(chatImageKey("r2:f/x")).toBeNull();
    expect(chatImageKey("r2:c/../../x")).toBeNull();
    expect(chatImageKey("data:image/png;base64,AAAA")).toBeNull();
    expect(chatImageKeys([{ parts: [{ type: "file", url: "r2:c/a/b" }, { type: "text" }] }, { parts: [{ url: "r2:c/a/c" }] }])).toEqual(new Set(["c/a/b", "c/a/c"]));
  });

  it("swaps r2: links for bytes before a turn", async () => {
    const messages: ModelMessage[] = [
      { role: "system", content: "s" },
      // The shape convertToModelMessages (AI SDK 7) makes from a file part's url.
      { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "file", mediaType: "image/png", data: { type: "url", url: new URL("r2:c/main/one") } }] },
      { role: "user", content: [{ type: "image", image: "r2:c/main/gone" }] },
      { role: "user", content: "plain" },
    ];
    const out = await withChatImages(messages, async (key) => (key === "c/main/one" ? { bytes: png, type: "image/png" } : null));
    expect(out![1]!.content).toEqual([{ type: "text", text: "what is this?" }, { type: "file", mediaType: "image/png", data: { type: "data", data: png } }]);
    expect(out![2]!.content).toEqual([{ type: "text", text: "[An image that is no longer stored]" }]);
    expect(out![3]).toBe(messages[3]);
    expect(await withChatImages([{ role: "user", content: "hi" }], async () => null)).toBeNull();
    // A bare string link (older shape) works too.
    const bare = await withChatImages([{ role: "user", content: [{ type: "file", mediaType: "image/png", data: "r2:c/main/one" }] }], async () => ({ bytes: png, type: "image/png" }));
    expect(bare![0]!.content).toEqual([{ type: "file", mediaType: "image/png", data: { type: "data", data: png } }]);
  });

  it("gives the description instead of the picture when an image model is set", async () => {
    const png = new Uint8Array([137, 80, 78, 71]);
    const msg = [{ role: "user" as const, content: [{ type: "file" as const, mediaType: "image/png", data: "r2:c/main/one" }] }];
    const load = async () => ({ bytes: png, type: "image/png" });
    const described = await withChatImages(msg, load, async (key) => `a cat (${key})`);
    expect(described![0]!.content).toEqual([{ type: "text", text: "[Image, described by the image model: a cat (c/main/one)]" }]);
    const failed = await withChatImages(msg, load, async () => {
      throw new Error("down");
    });
    expect(failed![0]!.content).toEqual([{ type: "text", text: "[An image the image model could not describe]" }]);
  });
});
