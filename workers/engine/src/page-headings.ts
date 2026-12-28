/**
 * Workers AI's HTML to Markdown conversion can leave out a page's main heading (example.com comes
 * back as its body text only). These put it back at the top.
 */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", hellip: "…" };
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "");

/** The words of a piece of HTML, on one line. */
export const htmlToText = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h: string) => codePoint(parseInt(h, 16)))
    .replace(/&#(\d{1,7});/g, (_, d: string) => codePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole)
    .replace(/\s+/g, " ")
    .trim();
const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** `markdown` with the page's main headings (or its title, when it has none) if they went missing. */
export function withMainHeading(html: string, markdown: string): string {
  const body = html.replace(/<!--[\s\S]*?-->|<(script|style|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const texts = (tag: string) => [...body.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`, "gi"))].map((m) => htmlToText(m[1]!).slice(0, 300)).filter(Boolean);
  const h1 = texts("h1");
  const wanted = [...new Set(h1.length ? h1.slice(0, 5) : texts("title").slice(0, 1))];
  const lines = new Set(markdown.split("\n").map(letters));
  const missing = wanted.filter((h) => letters(h) && !lines.has(letters(h)));
  return missing.length ? `${missing.map((h) => `# ${h}`).join("\n\n")}\n\n${markdown.trimStart()}` : markdown;
}

type ToMarkdown = Pick<Ai, "toMarkdown">;

/** The AI binding for web_fetch, which only uses it to convert pages. */
export function headingsKept(ai: Ai): Ai {
  const convert = async (file: { name: string; blob: Blob }) => {
    const result = await ai.toMarkdown(file);
    if (file.blob.type !== "text/html" || result.format === "error") return result;
    return { ...result, data: withMainHeading(await file.blob.text(), result.data) };
  };
  return { toMarkdown: convert as unknown as ToMarkdown["toMarkdown"] } as Ai;
}
