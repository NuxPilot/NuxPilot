/** Tidy a model-written title: first line, no quotes or markup, at most 60 chars. */
export function cleanTitle(raw: string): string | null {
  const t = raw
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean)
    ?.replace(/^(title:\s*)/i, "")
    .replace(/^["'“”‘’*#\s]+|["'“”‘’*.\s]+$/g, "")
    .trim();
  if (!t) return null;
  return t.length > 60 ? `${t.slice(0, 59)}…` : t;
}
