import MarkdownIt from "markdown-it";

/**
 * Markdown for assistant output. Raw HTML is disabled, so model output (which may echo untrusted
 * web content) cannot inject markup; links open in a new tab without an opener.
 */
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

const defaultLink = md.renderer.rules.link_open ?? ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
  const token = tokens[idx]!;
  token.attrSet("target", "_blank");
  token.attrSet("rel", "noopener noreferrer nofollow");
  return defaultLink(tokens, idx, opts, env, self);
};

/**
 * A picture from another site loads as soon as it is shown, and its address can carry anything: a
 * page that tricks the model could read private things out that way. So those become links, which
 * only open when pressed. NuxPilot's own pictures (and ones inside the text itself) still show.
 */
const defaultImage = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, opts, env, self) => {
  const token = tokens[idx]!;
  const src = String(token.attrGet("src") ?? "");
  if (/^data:image\//i.test(src) || /^\/(?![/\\])/.test(src)) return defaultImage(tokens, idx, opts, env, self);
  const text = md.utils.escapeHtml(token.content.trim() || src);
  return `<a href="${md.utils.escapeHtml(src)}" target="_blank" rel="noopener noreferrer nofollow">🖼 ${text}</a>`;
};

export const renderMarkdown = (text: string) => md.render(text);
