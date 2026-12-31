/**
 * Reading HTML from pages and mail without a DOM. Each function goes through the text once: a page
 * can be megabytes long, and a pattern like /<[^>]+>/ or /<script[\s\S]*?<\/script>/ starts over at
 * every "<" that is never closed, which could keep the engine busy for minutes.
 */

/** The outermost elements with these names ("script|style") and the comments, in order. Unclosed ones are left out. */
function* elements(html: string, names?: string): Generator<{ name: string; start: number; end: number; inner: string }> {
  const opening = new RegExp(names ? `<(?:!--|(?:${names})(?=[\\s/>]))` : "<!--", "gi");
  const unclosed = new Set<string>();
  for (let m = opening.exec(html); m; m = opening.exec(html)) {
    const name = m[0].slice(1).toLowerCase();
    if (unclosed.has(name)) continue;
    const comment = name === "!--";
    const closing = comment ? /--!?>/g : new RegExp(`</${name}(?=[\\s/>])`, "gi");
    // "<!-->" is a whole comment.
    closing.lastIndex = comment ? m.index + 2 : opening.lastIndex;
    const close = closing.exec(html);
    const end = close ? html.indexOf(">", close.index) + 1 : 0;
    if (!close || !end) {
      unclosed.add(name);
      continue;
    }
    yield { name, start: m.index, end, inner: comment ? "" : html.slice(html.indexOf(">", m.index) + 1, close.index) };
    opening.lastIndex = end;
  }
}

/** `html` with `by` in place of its comments and of the elements with these names ("script|style"), contents included. */
export function dropElements(html: string, by: string, names?: string): string {
  let out = "";
  let at = 0;
  for (const e of elements(html, names)) {
    out += html.slice(at, e.start) + by;
    at = e.end;
  }
  return out + html.slice(at);
}

/** What is inside each `<name>`. */
export const insides = (html: string, name: string) => [...elements(html, name)].filter((e) => e.name === name).map((e) => e.inner);

/** `html` with `by` in place of each tag. */
export function stripTags(html: string, by: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = html.indexOf("<", at);
    const close = open < 0 ? -1 : html.indexOf(">", open);
    if (close < 0) return out + html.slice(at);
    out += html.slice(at, open) + by;
    at = close + 1;
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", hellip: "…" };
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "");

/** `&lt;` → `<`. In one go, so text that shows an entity (`&amp;lt;`) keeps it (`&lt;`). */
export const decodeEntities = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,6}));/gi, (whole, hex?: string, dec?: string, name?: string) =>
    hex ? codePoint(parseInt(hex, 16)) : dec ? codePoint(Number(dec)) : (ENTITIES[name!.toLowerCase()] ?? whole),
  );
