import MarkdownIt from "markdown-it";

/**
 * Markdown → a standalone HTML document for downloads and PDFs. Raw HTML in the Markdown is not
 * rendered (reports and chats can echo web content), so the only markup is what Markdown makes.
 */
export const md = new MarkdownIt({ html: false, linkify: true, typographer: true });

const defaultLink = md.renderer.rules.link_open ?? ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
  tokens[idx]!.attrSet("rel", "noopener noreferrer nofollow");
  return defaultLink(tokens, idx, opts, env, self);
};

/** Pictures from other sites would load by opening the file or making the PDF, and their address can carry anything: links instead. */
const defaultImage = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, opts, env, self) => {
  const src = String(tokens[idx]!.attrGet("src") ?? "");
  if (/^data:image\//i.test(src)) return defaultImage(tokens, idx, opts, env, self);
  return `<a href="${escapeHtml(src)}" rel="noopener noreferrer nofollow">${escapeHtml(tokens[idx]!.content.trim() || src)}</a>`;
};

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// System fonts only: the PDF renderer has no network access to font hosts, and none is needed.
const CSS = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0 auto; max-width: 46rem; padding: 2.5rem 1.5rem 4rem;
    font: 11pt/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    color: #0b1f33; background: #fff;
  }
  h1, h2, h3, h4 { line-height: 1.25; margin: 1.6em 0 0.5em; color: #0b1f33; break-after: avoid; }
  h1 { font-size: 1.9em; margin-top: 0; }
  h2 { font-size: 1.4em; padding-bottom: 0.2em; border-bottom: 1px solid #d5e2ef; }
  h3 { font-size: 1.15em; }
  p, ul, ol, blockquote, pre, table { margin: 0 0 1em; }
  ul, ol { padding-left: 1.6em; }
  li + li { margin-top: 0.25em; }
  a { color: #0b66c3; text-decoration: none; word-break: break-word; }
  blockquote { margin-left: 0; padding: 0.1em 1em; color: #4a5d70; border-left: 0.25em solid #d5e2ef; }
  code { font: 0.9em/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: #eaf1f8; padding: 0.15em 0.35em; border-radius: 4px; }
  pre { background: #f5f9fd; padding: 0.9em 1em; border-radius: 6px; overflow-x: auto; break-inside: avoid; }
  pre code { background: none; padding: 0; }
  table { border-collapse: collapse; width: 100%; font-size: 0.95em; break-inside: avoid; }
  th, td { border: 1px solid #d5e2ef; padding: 0.4em 0.7em; text-align: left; vertical-align: top; }
  th { background: #f5f9fd; }
  hr { border: 0; border-top: 1px solid #d5e2ef; margin: 2em 0; }
  img { max-width: 100%; }
  .meta { color: #4a5d70; font-size: 0.9em; margin: -0.3em 0 2em; }
  .role { font-size: 0.8em; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: #4a5d70; margin: 2em 0 0.4em; border: 0; }
  @page { size: A4; margin: 18mm 16mm; }
  @media print { body { max-width: none; padding: 0; } a { color: #0b66c3; } }
`;

/** A full HTML page around rendered Markdown. `meta` is a line under the title (plain text). */
export function documentHtml(opts: { title: string; markdown: string; meta?: string }): string {
  const body = md.render(opts.markdown);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
<style>${CSS}</style>
</head>
<body>
${opts.meta ? `<p class="meta">${escapeHtml(opts.meta)}</p>\n` : ""}${body}
</body>
</html>`;
}

/** The first "# Heading" of a Markdown file, for a title; else the fallback. */
export function markdownTitle(markdown: string, fallback: string): string {
  const m = /^#\s+(.+?)\s*#*\s*$/m.exec(markdown);
  return m?.[1]?.trim() || fallback;
}
