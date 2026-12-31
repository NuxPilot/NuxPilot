import { decodeEntities, dropElements, insides, stripTags } from "./html";

/**
 * Workers AI's HTML to Markdown conversion can leave out a page's main heading (example.com comes
 * back as its body text only). These put it back at the top.
 */

/** The words of a piece of HTML, on one line. */
export const htmlToText = (html: string) => decodeEntities(stripTags(html, " ")).replace(/\s+/g, " ").trim();
const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** `markdown` with the page's main headings (or its title, when it has none) if they went missing. */
export function withMainHeading(html: string, markdown: string): string {
  const body = dropElements(html, " ", "script|style|template|svg");
  const texts = (tag: string) => insides(body, tag).map((inner) => htmlToText(inner).slice(0, 300)).filter(Boolean);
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
