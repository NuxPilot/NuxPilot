import { env } from "cloudflare:workers";
import { defineHandler } from "nitro/h3";
import { useRuntimeConfig } from "nitro/runtime-config";
import { requireOwner } from "../utils/session";
import { manifestRequestUrl, newerVersion, type UpdateManifest } from "../utils/version";

const CACHE_SECONDS = 6 * 60 * 60;

/**
 * This instance's version, and whether a newer release is out. The release manifest
 * (`{ "version": "1.1.0", "url": "…", "notes": "…" }`) is read from UPDATE_MANIFEST_URL, at most
 * every 6 hours (Cache API), with this version added as `?v=` so a host of our own could count
 * installs per version; with no URL set, no check is made. The installer sets it to the file each
 * GitHub release carries. Updating is `pnpm nuxpilot update`.
 */
export default defineHandler(async (event) => {
  await requireOwner(event);
  const current = String(useRuntimeConfig().public.appVersion ?? "0.0.0");
  const manifestUrl = (env as unknown as { UPDATE_MANIFEST_URL?: string }).UPDATE_MANIFEST_URL;
  if (!manifestUrl) return { current, latest: null, newer: false };
  try {
    const cache = (caches as unknown as { default: Cache }).default;
    const requestUrl = manifestRequestUrl(manifestUrl, current);
    const key = new Request(requestUrl);
    let res = await cache.match(key);
    if (!res) {
      const fresh = await fetch(requestUrl, { signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
      // Nothing released yet: as good as "you have the latest", and not worth asking again soon.
      const none = fresh.status === 404;
      if (!fresh.ok && !none) throw new Error(`manifest ${fresh.status}`);
      res = new Response(none ? JSON.stringify({ version: current }) : await fresh.text(), { headers: { "content-type": "application/json", "cache-control": `max-age=${CACHE_SECONDS}` } });
      await cache.put(key, res.clone());
    }
    const m = (await res.json()) as UpdateManifest;
    if (typeof m.version !== "string") throw new Error("manifest has no version");
    const url = typeof m.url === "string" && /^https:\/\//.test(m.url) ? m.url : null;
    return { current, latest: m.version, newer: newerVersion(m.version, current), url, notes: typeof m.notes === "string" ? m.notes.slice(0, 500) : null };
  } catch (err) {
    console.warn("[version] check failed", err instanceof Error ? err.message : err);
    return { current, latest: null, newer: false };
  }
});
