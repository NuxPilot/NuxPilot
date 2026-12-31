import { readApproval, splitAttached, withoutEnd } from "@nuxpilot/shared";
import { describe, expect, it } from "vitest";
import { htmlToText as mailToText } from "../src/channels/email";
import { decodeEntities, dropElements, insides, stripTags } from "../src/html";
import { withMainHeading } from "../src/page-headings";
import { meaningful } from "../src/portability/foreign";
import { ownerAskedToDelete } from "../src/safety";
import { htmlToText as pageToText } from "../src/skills/learn";

describe("reading HTML", () => {
  it("drops elements with their contents, and comments", () => {
    expect(dropElements("a<script>x</script>b<STYLE type='a'>y</style >c<!-- <p>d</p> -->e", "|", "script|style")).toBe("a|b|c|e");
    expect(dropElements("a<script>x</script\n foo>b", "", "script")).toBe("ab");
    // An element of another name, an unclosed one, and an empty comment.
    expect(dropElements("<header>a</header><head>b</head>", "", "head")).toBe("<header>a</header>");
    expect(dropElements("a<script>b<style>c</style>d", "", "script|style")).toBe("a<script>bd");
    expect(dropElements("<!-->a<!-- b -->c<!-- d --!>e", "")).toBe("ace");
  });
  it("finds what is inside an element", () => {
    expect(insides("<h1 class='x'>A <b>b</b></h1><!-- <h1>no</h1> --><h1>C</h1>", "h1")).toEqual(["A <b>b</b>", "C"]);
  });
  it("strips tags, and keeps a lone <", () => {
    expect(stripTags("<p>a</p> 1 < 2", "")).toBe("a 1 < 2");
  });
  it("decodes an entity once", () => {
    expect(decodeEntities("&lt;b&gt; &#39;&#x41;&#39; &amp;lt; &#38;lt; &unknown; &constructor;")).toBe("<b> 'A' &lt; &lt; &unknown; &constructor;");
    expect(mailToText("<p>Write &amp;lt;br&amp;gt;</p>")).toBe("Write &lt;br&gt;");
    expect(pageToText("<p>Write &amp;lt;br&amp;gt;</p>")).toBe("Write &lt;br&gt;");
  });
  it("reads mail lists and links apart", () => {
    expect(mailToText("<link rel='a'><ul><li class='x'>One   </li><li>Two</li></ul>")).toBe("- One\n- Two");
  });
});

// Text anyone can send, shaped to make patterns start over. Reading once takes a few milliseconds;
// the patterns these replaced slowed down with the square of the length, or worse.
describe("hostile text doesn't stall the engine", () => {
  const N = 300_000;
  const cases: Record<string, () => unknown> = {
    "newlines in a message": () => splitAttached(`${"\n".repeat(N)}x`),
    "a long list that isn't one": () => splitAttached(`Attachments:${"\n- a (a/b, 1 bytes, x)".repeat(10_000)}\nx`),
    "a line of half descriptions": () => splitAttached(`Attachments:\n- a${" (a/b".repeat(N / 5)}`),
    "unfinished file notes": () => splitAttached("[File saved to /workspace/".repeat(10_000)),
    "unfinished tool outputs": () => readApproval(`[Approval] The owner approved x in Telegram. It ran:${"<untrusted_tool_output>\n".repeat(10_000)}`),
    slashes: () => withoutEnd(`${"/".repeat(N)}a`, "/"),
    "quotes before a file name": () => ownerAskedToDelete("a.md", `delete ${"'".repeat(N)}a${"'".repeat(N)}b`),
    "comments left open": () => meaningful("<!--".repeat(N / 4)),
  };
  for (const [name, html] of Object.entries({
    "tags left open": "<".repeat(N),
    "scripts left open": "<script>".repeat(N / 8),
    "headings left open": "<h1>".repeat(N / 4),
    "closing tags left open": `<script>${"</script ".repeat(N / 9)}`,
    "list items left open": "<li ".repeat(N / 4),
    "spaces": `${" ".repeat(N)}x`,
  })) {
    cases[`${name}, in mail`] = () => mailToText(html);
    cases[`${name}, in a page`] = () => pageToText(html);
    cases[`${name}, looking for headings`] = () => withMainHeading(html, "x");
  }
  it.each(Object.entries(cases))("%s", (_, run) => {
    const start = performance.now();
    run();
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
