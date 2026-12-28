import { strFromU8, unzipSync, zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { type Bundle, BUNDLE_FORMAT, buildZip, exportFileName, readZip, transcript, zipStream } from "../src/portability/bundle";

const bundle = (): Bundle => ({
  manifest: { format: BUNDLE_FORMAT, version: 1, exportedAt: "2026-12-23T00:00:00.000Z", counts: { chats: 1 } },
  settings: { timezone: "Europe/London" },
  memoryBlocks: [{ label: "memory", content: "- likes tea" }],
  rules: [{ text: "Be brief.", active: true, provenance: { source: "owner" }, createdAt: 1 }],
  tasks: [{ id: "t1", title: "Brief" }],
  skills: {
    skills: [{ name: "shout", status: "active", current_version: 2 }],
    versions: [
      { name: "shout", version: 1, draft_json: JSON.stringify({ name: "shout", scripts: [{ path: "scripts/s.js", content: "old" }], references: [] }), skill_md: "---\nname: shout\n---\nold" },
      { name: "shout", version: 2, draft_json: JSON.stringify({ name: "shout", scripts: [{ path: "scripts/s.js", content: "new" }], references: [] }), skill_md: "---\nname: shout\n---\nnew" },
    ],
  },
  mcpServers: [{ name: "Linear", url: "https://mcp.linear.app/sse", policy: "auto" }],
  channels: [{ platform: "telegram", display: "@me" }],
  chats: [{ id: "main", title: "Main", createdAt: 0, updatedAt: 0, messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "Hi" }] }, { id: "m2", role: "assistant", parts: [{ type: "text", text: "Hello!" }] }] }],
  files: [{ path: "/workspace/notes/a.txt", bytes: strToU8("hello") }],
});

describe("export bundle", () => {
  it("round-trips and adds readable copies", async () => {
    const zip = await buildZip(bundle());
    const files = unzipSync(zip);
    expect(Object.keys(files)).toEqual(expect.arrayContaining(["README.md", "chats/main.md", "skills/shout/SKILL.md", "skills/shout/scripts/s.js", "files/workspace/notes/a.txt"]));
    // Only the current version is written out as files.
    expect(strFromU8(files["skills/shout/scripts/s.js"]!)).toBe("new");
    const back = readZip(zip);
    expect(back.settings).toEqual({ timezone: "Europe/London" });
    expect(back.chats[0]!.messages).toHaveLength(2);
    expect(back.files).toEqual([{ path: "/workspace/notes/a.txt", bytes: strToU8("hello") }]);
    expect(back.skills.versions).toHaveLength(2);
  });

  it("reads each file only when its turn comes, and names the ones it couldn't read", async () => {
    let read = 0;
    const file = (path: string, bytes: Uint8Array | null) => ({ path, read: async () => (read++, bytes) });
    const reader = zipStream(bundle(), { files: [file("/workspace/a.txt", strToU8("a")), file("/workspace/gone.pdf", null), file("/workspace/b.txt", strToU8("b"))], chatImages: [] }).getReader();
    const chunks = [(await reader.read()).value!];
    expect(read).toBe(0);
    for (let r = await reader.read(); !r.done; r = await reader.read()) chunks.push(r.value);
    const back = readZip(new Uint8Array(await new Blob(chunks as Uint8Array<ArrayBuffer>[]).arrayBuffer()));
    expect(back.files.map((f) => f.path)).toEqual(["/workspace/a.txt", "/workspace/b.txt"]);
    expect(back.manifest).toMatchObject({ missing: ["/workspace/gone.pdf"], counts: { chats: 1, files: 2 } });
  });

  it("refuses what is not an export", () => {
    expect(() => readZip(strToU8("nope"))).toThrow(/not a zip/);
    expect(() => readZip(zipSync({ "a.txt": strToU8("x") }))).toThrow(/not an assistant export/);
    const future = zipSync({ "manifest.json": strToU8(JSON.stringify({ format: BUNDLE_FORMAT, version: 99 })) });
    expect(() => readZip(future)).toThrow(/newer version/);
    const other = zipSync({ "manifest.json": strToU8(JSON.stringify({ format: "someone-elses-export", version: 1 })) });
    expect(() => readZip(other)).toThrow(/not an assistant export/);
  });

  it("writes readable transcripts and dated names", () => {
    expect(transcript(bundle().chats[0]!)).toContain("## You\n\nHi\n\n## Assistant\n\nHello!");
    expect(exportFileName(new Date("2026-12-23T10:00:00Z"))).toBe("assistant-export-2026-12-23.zip");
  });
});
