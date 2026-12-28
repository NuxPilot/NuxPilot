/**
 * Which sites the browser may open (Settings → Browser). Enforced by Browser Run itself
 * (hostname guardrails, fixed when a browser session starts), so a page can't talk the model
 * past it. Default: any site. Blocked requests get a 403 from Cloudflare.
 */

export const MAX_SITES = 25; // each site takes two of Browser Run's 50 entries (apex and subdomains)

export interface BrowserSites {
  mode: "any" | "only";
  sites: string[];
  /** Also allow Cloudflare's "common-cdns" set, which most sites load scripts and images from. */
  cdns: boolean;
}

export const DEFAULT_BROWSER_SITES: BrowserSites = { mode: "any", sites: [], cdns: true };

const HOST = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** "https://www.bbc.co.uk/news" → "bbc.co.uk"; "*.github.com" stays; nonsense → null. */
export function cleanSite(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  const wildcard = s.startsWith("*.");
  if (wildcard) s = s.slice(2);
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").split(/[/?#]/)[0]!.replace(/:\d+$/, "").replace(/^www\./, "").replace(/\.$/, "");
  const host = wildcard ? `*.${s}` : s;
  return HOST.test(host) ? host : null;
}

export function cleanBrowserSites(input: unknown): BrowserSites | { error: string } {
  const o = (input ?? {}) as Partial<Record<keyof BrowserSites, unknown>>;
  const mode = o.mode === "only" ? "only" : "any";
  const list = Array.isArray(o.sites) ? o.sites : typeof o.sites === "string" ? o.sites.split(/[\s,]+/) : [];
  const sites: string[] = [];
  const bad: string[] = [];
  for (const raw of list) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const site = cleanSite(raw);
    if (!site) bad.push(raw.trim());
    else if (!sites.includes(site)) sites.push(site);
  }
  // With no limits the list isn't used: keep the good entries for later, drop the rest.
  if (bad.length && mode === "only") return { error: `Not a website: ${bad.slice(0, 5).join(", ")}. Use names like example.com.` };
  if (sites.length > MAX_SITES) return { error: `At most ${MAX_SITES} sites. Remove some first.` };
  if (mode === "only" && !sites.length) return { error: "Add at least one site, or choose Any site." };
  return { mode, sites, cdns: o.cdns !== false };
}

/** Browser Run guardrails for the setting; undefined means no limits. */
export function guardrailsFor(s: BrowserSites): { allowedDomains: string[]; allowedDomainSets?: string[] } | undefined {
  if (s.mode !== "only" || !s.sites.length) return undefined;
  const domains = new Set<string>();
  for (const site of s.sites) {
    if (site.startsWith("*.")) domains.add(site);
    else {
      domains.add(site);
      domains.add(`*.${site}`);
    }
  }
  return { allowedDomains: [...domains].slice(0, 50), ...(s.cdns ? { allowedDomainSets: ["common-cdns"] } : {}) };
}
