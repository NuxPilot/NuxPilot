/**
 * Image generation (Workers AI, FLUX.1 schnell): the generate_image tool's helpers. The hub runs
 * the model and saves the picture in the workspace under /workspace/images/<day>/.
 */

export const IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
/** FLUX schnell takes 1–8 steps; 6 is a good balance of detail and speed. */
export const IMAGE_STEPS = 6;
/** FLUX makes 1024×1024 pictures by default: four 512×512 tiles, which is how it is billed. */
export const IMAGE_TILES = 4;

export type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

/** What a file really is, from its first bytes (never from its name). */
export function sniffImage(bytes: Uint8Array): ImageType | null {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

const EXT: Record<ImageType, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** /workspace/images/2026-12-24/red-fox-logo-k3f9.jpg — readable, and never overwrites one. */
export function imagePath(nameOrPrompt: string, type: ImageType, now: Date, random = Math.random().toString(36).slice(2, 6)): string {
  const slug =
    nameOrPrompt
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(" ")
      .filter(Boolean)
      .slice(0, 6)
      .join("-")
      .slice(0, 40)
      .replace(/-+$/, "") || "image";
  return `/workspace/images/${now.toISOString().slice(0, 10)}/${slug}-${random}.${EXT[type]}`;
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Run FLUX on Workers AI; returns the picture's bytes. */
export async function workersAiImage(ai: Ai, prompt: string): Promise<Uint8Array> {
  const r = (await ai.run(IMAGE_MODEL as never, { prompt, steps: IMAGE_STEPS } as never)) as { image?: string };
  if (!r?.image) throw new Error("The image model returned no picture.");
  return fromBase64(r.image);
}

/** End-to-end tests (FAKE_MODEL=1): a 1×1 PNG, no network. */
export const FAKE_IMAGE = fromBase64("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");
