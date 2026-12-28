import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { splitBackup } from "../app/utils/backup-zip";

const MB = 1024 * 1024;
const names = (zip: Uint8Array) => Object.keys(unzipSync(zip)).sort();

describe("splitting an export", () => {
  it("sends the files in batches, and nothing twice or not at all", () => {
    const big = new Uint8Array(12 * MB).fill(7);
    const zip = zipSync(
      {
        "manifest.json": strToU8('{"format":"nuxpilot-export"}'),
        "chats/main.json": strToU8("{}"),
        "files/workspace/a.bin": big,
        "files/workspace/b.bin": big,
        "files/workspace/c.txt": strToU8("c"),
        "chat-images/c/main/1": strToU8("img"),
        "data/chat-images.json": strToU8('[{"key":"c/main/1","type":"image/png"}]'),
      },
      { level: 0 },
    );
    const split = splitBackup(zip);
    expect(split.batches).toBe(2);
    expect(names(split.core())).toEqual(["chats/main.json", "data/chat-images.json", "manifest.json"]);
    const parts = [split.batch(0), split.batch(1)].map((b) => unzipSync(b));
    expect(parts.flatMap((p) => Object.keys(p).filter((n) => /^(files|chat-images)\//.test(n))).sort()).toEqual(["chat-images/c/main/1", "files/workspace/a.bin", "files/workspace/b.bin", "files/workspace/c.txt"]);
    for (const p of parts) expect(p["manifest.json"]).toBeTruthy();
    const withImage = parts.find((p) => p["chat-images/c/main/1"])!;
    expect(strFromU8(withImage["data/chat-images.json"]!)).toContain("image/png");
    const b = parts[1]!["files/workspace/b.bin"]!; // compared by hand: toEqual on 12 MB takes a minute
    expect([b.byteLength, b[0], b.at(-1)]).toEqual([12 * MB, 7, 7]);
  });

  it("an export with no files is just the first part, and other files are refused", () => {
    expect(splitBackup(zipSync({ "manifest.json": strToU8("{}") })).batches).toBe(0);
    expect(() => splitBackup(strToU8("nope"))).toThrow(/not a zip/);
    expect(() => splitBackup(zipSync({ "a.txt": strToU8("a") }))).toThrow(/not an assistant export/);
  });
});
