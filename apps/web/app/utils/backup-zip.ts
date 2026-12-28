import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";

const BATCH_BYTES = 20 * 1024 * 1024;
const BATCH_FILES = 200;
const IMAGE_LIST = "data/chat-images.json";
const isBulk = (path: string) => path.startsWith("files/") || path.startsWith("chat-images/");

/**
 * An export as a series of smaller ones: first everything but the files and images, then those a
 * batch at a time. The engine merges each, so the size of an export doesn't matter to it, and
 * sending one twice adds nothing. Each is made only when it's asked for.
 */
export function splitBackup(zip: Uint8Array): { batches: number; core(): Uint8Array<ArrayBuffer>; batch(i: number): Uint8Array<ArrayBuffer> } {
  const bulk: { name: string; size: number }[] = [];
  let core: Zippable;
  try {
    core = unzipSync(zip, {
      filter: (f) => {
        if (!isBulk(f.name)) return true;
        if (!f.name.endsWith("/")) bulk.push({ name: f.name, size: f.originalSize });
        return false;
      },
    });
  } catch {
    throw new Error("That is not a zip file.");
  }
  if (!core["manifest.json"]) throw new Error("That zip is not an assistant export (no manifest).");
  const manifest = core["manifest.json"] as Uint8Array;
  const images = core[IMAGE_LIST] ? (JSON.parse(strFromU8(core[IMAGE_LIST] as Uint8Array)) as { key: string }[]) : [];

  const batches: Set<string>[] = [];
  let bytes = 0;
  for (const f of bulk) {
    const current = batches.at(-1);
    if (!current || current.size >= BATCH_FILES || bytes + f.size > BATCH_BYTES) {
      batches.push(new Set([f.name]));
      bytes = f.size;
    } else {
      current.add(f.name);
      bytes += f.size;
    }
  }

  return {
    batches: batches.length,
    core: () => zipSync(core, { level: 6 }),
    batch(i) {
      const names = batches[i]!;
      const out: Zippable = unzipSync(zip, { filter: (f) => names.has(f.name) });
      out["manifest.json"] = manifest;
      out[IMAGE_LIST] = strToU8(JSON.stringify(images.filter((m) => names.has(`chat-images/${m.key}`))));
      return zipSync(out, { level: 0 });
    },
  };
}
