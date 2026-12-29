import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ago } from "~/utils/dates";
import { errorText } from "~/utils/error-text";
import { lineDiff } from "~/utils/line-diff";
import { renderMarkdown } from "~/utils/markdown";

describe("ago", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
  afterEach(() => void vi.useRealTimers());

  test("rounds to the nearest useful unit", () => {
    const before = (s: number) => ago(Date.now() - s * 1000);
    expect(ago(null)).toBe("never");
    expect(before(59)).toBe("just now");
    expect(before(300)).toBe("5 min ago");
    expect(before(3 * 3600)).toBe("3 h ago");
  });
});

test("lineDiff marks kept, removed and added lines, and ignores blank ones", () => {
  expect(lineDiff("a\n\nb\nc", "a\nx\nc").map((l) => `${l.kind}:${l.text}`)).toEqual(["same:a", "del:b", "add:x", "same:c"]);
});

describe("markdown from the model", () => {
  test("raw HTML and script links stay text", () => {
    expect(renderMarkdown("<img src=x onerror=alert(1)>")).not.toContain("<img");
    expect(renderMarkdown("[x](javascript:alert(1))")).not.toContain("href");
  });

  test("pictures from other sites are links, so showing a reply calls nobody", () => {
    for (const src of ["https://evil.test/?d=secret", "//evil.test/x"]) {
      const html = renderMarkdown(`![a <b>](${src})`);
      expect(html).not.toContain("<img");
      expect(html).toContain(`<a href="${src}" target="_blank"`);
    }
    expect(renderMarkdown("![x](/icon.svg)")).toContain('<img src="/icon.svg"');
  });

  test("links open in a new tab without an opener", () => {
    expect(renderMarkdown("[x](https://example.com)")).toContain('target="_blank" rel="noopener noreferrer nofollow"');
  });
});

test("errorText finds the reason, whoever sent the error", () => {
  // The web app's own API: `error` is only a flag, and `statusText` drops "–".
  expect(errorText({ data: { error: true, status: 400, statusText: "Use 132 letters", message: "Use 1–32 letters" }, message: "[PUT] 400" })).toBe("Use 1–32 letters");
  // The engine's routes send the sentence as `error`.
  expect(errorText({ data: { error: "File not found" }, message: "[GET] 404" })).toBe("File not found");
  expect(errorText(new Error("Hub is away"))).toBe("Hub is away");
  expect(errorText({ data: { error: true } })).toBe("Request failed");
  expect(errorText(undefined)).toBe("Request failed");
});
