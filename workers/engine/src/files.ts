import type { StoredFiles } from "./stored-files";
import { sniffImage } from "./images";

export const WORKSPACE_ROOT = "/workspace";
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Normalise a client path and keep it inside /workspace (no `..` escapes). */
export function safePath(input: string | null | undefined): string {
  const raw = (input ?? "").replace(/\\/g, "/");
  const parts: string[] = [];
  for (const seg of raw.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  if (parts[0] === "workspace") parts.shift();
  return [WORKSPACE_ROOT, ...parts].join("/");
}

const json = (data: unknown, status = 200) => Response.json(data, { status });

/** Largest image ?view=1 shows inline. */
const MAX_VIEW_BYTES = 15 * 1024 * 1024;

/**
 * File browser over HTTP for the hub's shared workspace (bulky files in R2, see stored-files.ts):
 *   GET    …/files?path=/workspace/dir        → directory listing (JSON)
 *   GET    …/files?path=/workspace/a.txt      → file bytes (always as a download)
 *   PUT    …/files?path=/workspace/a.txt      → upload (body = bytes, ≤ 25 MB)
 *   POST   …/files?path=/workspace/new        → make a folder
 *   DELETE …/files?path=/workspace/a.txt      → delete (directories recursively)
 * The web app has already authenticated the owner and pinned the hub to them. `onRemoved` runs
 * after a delete that left R2 objects to clean up.
 */
export async function handleFiles(files: StoredFiles, request: Request, onRemoved?: () => void): Promise<Response> {
  const url = new URL(request.url);
  const path = safePath(url.searchParams.get("path"));
  try {
    switch (request.method) {
      case "GET": {
        const stat = await files.stat(path);
        if (!stat) {
          if (path === WORKSPACE_ROOT) return json({ path, entries: [] });
          return json({ error: "Not found" }, 404);
        }
        if (stat.isDirectory) {
          const entries = (await files.readdir(path)).map((e) => ({
            name: e.name,
            path: `${path === "/" ? "" : path}/${e.name}`,
            size: e.size,
            mtime: e.mtime,
            dir: e.isDirectory,
          }));
          entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
          return json({ path, entries });
        }
        // ?view=1: show a picture in the page (chat images, previews). Only for real images,
        // judged by their bytes; everything else stays a download.
        if (url.searchParams.get("view") === "1" && stat.size <= MAX_VIEW_BYTES) {
          const bytes = await files.read(path).catch(() => null);
          const type = bytes ? sniffImage(bytes) : null;
          if (bytes && type) {
            return new Response(bytes, {
              headers: {
                "content-type": type,
                "content-length": String(bytes.byteLength),
                "cache-control": "private, max-age=300",
                "x-content-type-options": "nosniff",
                "content-security-policy": "default-src 'none'; sandbox",
              },
            });
          }
        }
        const file = await files.open(path);
        if (!file) return json({ error: "That file's contents are missing from storage." }, 410);
        const name = path.split("/").pop() ?? "file";
        return new Response(file.body, {
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(file.size),
            // Always a download: workspace files may hold model- or web-authored HTML.
            "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
            "x-content-type-options": "nosniff",
          },
        });
      }
      case "PUT": {
        const len = Number(request.headers.get("content-length") ?? 0);
        if (len > MAX_UPLOAD_BYTES) return json({ error: "File too large (max 25 MB)" }, 413);
        const bytes = new Uint8Array(await request.arrayBuffer());
        if (bytes.byteLength > MAX_UPLOAD_BYTES) return json({ error: "File too large (max 25 MB)" }, 413);
        const { size } = await files.write(path, bytes);
        return json({ ok: true, path, size });
      }
      case "POST": {
        if (await files.stat(path)) return json({ error: "Something with that name is already there." }, 409);
        await files.mkdir(path);
        return json({ ok: true, path });
      }
      case "DELETE": {
        if (path === WORKSPACE_ROOT) return json({ error: "Cannot delete the workspace root" }, 400);
        const { hadObjects } = await files.remove(path);
        if (hadObjects) onRemoved?.();
        return json({ ok: true });
      }
      default:
        return json({ error: "Method not allowed" }, 405);
    }
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}
