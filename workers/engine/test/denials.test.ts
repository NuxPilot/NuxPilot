import type { ModelMessage, UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { alreadyDenied, DENIED_REASON, explainDenials } from "../src/denials";
import { withMainHeading } from "../src/page-headings";
import { skillName } from "../src/skills/learn";

describe("a denied tool call", () => {
  const user = { id: "u", role: "user", parts: [{ type: "text", text: "fetch it" }] } as UIMessage;
  const denied = (input: object) => ({ id: "a", role: "assistant", parts: [{ type: "tool-web_fetch", toolCallId: "1", state: "output-denied", input }] }) as unknown as UIMessage;

  it("isn't asked again for the same thing in that turn", () => {
    const chat = [user, denied({ url: "https://example.org", format: "raw" })];
    expect(alreadyDenied(chat, "web_fetch", { url: "https://example.org" })).toBe(true);
    expect(alreadyDenied(chat, "web_fetch", { url: "https://example.com" })).toBe(false);
    expect(alreadyDenied(chat, "web_search", { url: "https://example.org" })).toBe(false);
    // Their next message starts afresh.
    expect(alreadyDenied([...chat, user], "web_fetch", { url: "https://example.org" })).toBe(false);
  });

  it("is explained to the model", () => {
    const messages = [
      { role: "user", content: "x" },
      { role: "tool", content: [{ type: "tool-approval-response", approvalId: "1", approved: false }, { type: "tool-result", toolCallId: "1", toolName: "t", output: { type: "execution-denied" } }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "2", toolName: "t", output: { type: "error-text", value: "Tool call execution denied." } }] },
    ] as ModelMessage[];
    const out = JSON.stringify(explainDenials(messages));
    expect(out.split(DENIED_REASON)).toHaveLength(4);
    expect(explainDenials([messages[0]!])).toBeNull();
  });
});

describe("a page's main heading", () => {
  const html = "<html><head><title>Example &amp; co</title></head><body><div><h1 class='x'>Example <b>Domain</b></h1><p>Text here.</p></div></body></html>";
  it("is put back when the conversion drops it", () => {
    expect(withMainHeading(html, "\nText here.")).toBe("# Example Domain\n\nText here.");
    expect(withMainHeading(html, "# Example Domain\n\nText here.")).toBe("# Example Domain\n\nText here.");
    expect(withMainHeading(html, "Example Domain\n=====\nText")).not.toContain("# Example");
    expect(withMainHeading(html, "This Example Domain is mentioned.")).toMatch(/^# Example Domain/);
  });
  it("falls back on the title, and skips scripts and comments", () => {
    expect(withMainHeading(html.replace(/<h1.*<\/h1>/, ""), "Text here.")).toBe("# Example & co\n\nText here.");
    expect(withMainHeading("<!-- <h1>No</h1> --><script>'<h1>No</h1>'</script><p>Hi</p>", "Hi")).toBe("Hi");
    expect(withMainHeading("<h1>&#99999999; &#x110000;ok</h1>", "")).toContain("# ");
  });
});

describe("a skill name the owner asked for", () => {
  it("is tidied into a valid one", () => {
    expect(skillName("test-workers-fetch")).toBe("test-workers-fetch");
    expect(skillName(" Test Workers: fetch! ")).toBe("test-workers-fetch");
    expect(() => skillName("???")).toThrow(/can't be a skill name/);
  });
});
