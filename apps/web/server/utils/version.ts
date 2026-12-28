/** Compare dotted versions ("1.2.10" > "1.2.9"); a pre-release suffix sorts before its release. */
export function newerVersion(latest: string, current: string): boolean {
  const parse = (v: string) => {
    const [core = "", pre] = v.trim().replace(/^v/, "").split("-", 2);
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre: pre ?? null };
  };
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.nums.length, b.nums.length); i++) {
    const d = (a.nums[i] ?? 0) - (b.nums[i] ?? 0);
    if (d) return d > 0;
  }
  if (a.pre === b.pre) return false;
  if (a.pre === null) return true; // 1.0.0 is newer than 1.0.0-rc.1
  if (b.pre === null) return false;
  return a.pre > b.pre;
}

export interface UpdateManifest {
  version: string;
  url?: string;
  notes?: string;
}

/**
 * The address the update check fetches: the manifest URL with this instance's version added as
 * `v`, so whoever serves the manifest can count active installs per version. Nothing else is sent,
 * and the request comes from Cloudflare's network, not the owner's own connection.
 */
export function manifestRequestUrl(manifestUrl: string, version: string): string {
  const url = new URL(manifestUrl);
  url.searchParams.set("v", version);
  return url.toString();
}
