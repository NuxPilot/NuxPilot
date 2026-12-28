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

export const renderMarkdown = (text: string) => md.render(text);
