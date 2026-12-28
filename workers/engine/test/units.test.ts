import { describe, expect, it } from "vitest";
import { chunk, stripConvertMetadata, toFtsQuery } from "../src/doc-index";
import { safePath } from "../src/files";
import { contentToText, mcpToolKey, needsApproval } from "../src/mcp";
import { estimateCost } from "../src/usage";
import { cleanTitle } from "../src/titles";

describe("safePath", () => {
  it("keeps paths inside /workspace", () => {
    expect(safePath("/workspace/notes/a.txt")).toBe("/workspace/notes/a.txt");
    expect(safePath("notes/a.txt")).toBe("/workspace/notes/a.txt");
    expect(safePath("/workspace/../../etc/passwd")).toBe("/workspace/etc/passwd");
    expect(safePath("..\\..\\x")).toBe("/workspace/x");
    expect(safePath("")).toBe("/workspace");
    expect(safePath(null)).toBe("/workspace");
  });
});

describe("chunk", () => {
  it("returns nothing for empty text", () => {
    expect(chunk("  \n ")).toEqual([]);
  });

  it("keeps short text whole", () => {
    expect(chunk("hello world")).toEqual(["hello world"]);
  });

  it("splits long text with overlap and covers everything", () => {
    const para = (n: number) => `Paragraph ${n}. ${"lorem ipsum ".repeat(40)}`;
    const text = Array.from({ length: 12 }, (_, i) => para(i)).join("\n\n");
    const parts = chunk(text);
    expect(parts.length).toBeGreaterThan(3);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(1_500);
    for (let i = 0; i < 12; i++) expect(parts.some((p) => p.includes(`Paragraph ${i}.`))).toBe(true);
  });
});

describe("toFtsQuery", () => {
  it("quotes terms, ORs them and prefix-matches the last", () => {
    expect(toFtsQuery("Durable Objects alarms")).toBe('"durable" OR "objects" OR "alarms"*');
  });

  it("neutralises FTS syntax and drops 1-char noise", () => {
    expect(toFtsQuery('a "x" NEAR(foo, bar) OR -baz*')).toBe('"near" OR "foo" OR "bar" OR "or" OR "baz"*');
    expect(toFtsQuery("!!!")).toBe("");
  });
});

describe("MCP helpers", () => {
  it("builds provider-safe tool names", () => {
    expect(mcpToolKey("CF Docs", "search_cloudflare_documentation")).toBe("mcp_cf_docs_search_cloudflare_documentation");
    expect(mcpToolKey("X", "a".repeat(100))).toHaveLength(64);
  });

  it("applies approval policies", () => {
    expect(needsApproval({ policy: "auto", readOnly: true })).toBe(false);
    expect(needsApproval({ policy: "auto", readOnly: false })).toBe(true);
    expect(needsApproval({ policy: "always", readOnly: true })).toBe(true);
    expect(needsApproval({ policy: "never", readOnly: false })).toBe(false);
  });

  it("flattens tool content", () => {
    expect(
      contentToText([
        { type: "text", text: "a" },
        { type: "image", mimeType: "image/png", data: "..." },
        { type: "resource", resource: { uri: "x://y", text: "r" } },
      ]),
    ).toBe("a\n[image image/png omitted]\nr");
  });
});

describe("estimateCost", () => {
  it("uses per-million prices and treats unknown as free", () => {
    expect(estimateCost({ inputUsdPerMtok: 3, outputUsdPerMtok: 15 }, { inputTokens: 1_000_000, outputTokens: 100_000 })).toBeCloseTo(4.5);
    expect(estimateCost({}, { inputTokens: 5000, outputTokens: 5000 })).toBe(0);
  });

  it("counts cached input at the maker's cached price, and at full price when it isn't known", () => {
    const usage = { inputTokens: 1_000_000, inputTokenDetails: { cacheReadTokens: 900_000 } };
    const prices = { inputUsdPerMtok: 0.3, outputUsdPerMtok: 1.2 };
    const cost = (provider: "direct_byok" | "gateway_byok" | "gateway_catalog", model: string) => estimateCost({ ...prices, provider, model }, usage);
    const discounted = 0.1 * 0.3 + 0.9 * 0.006;
    expect(cost("direct_byok", "deepseek-flash")).toBeCloseTo(discounted, 6);
    expect(cost("gateway_byok", "deepseek/deepseek-v4.1-flash-1214")).toBeCloseTo(discounted, 6);
    expect(cost("direct_byok", "claude-sonnet-5-6-20261101")).toBeCloseTo(0.3 * (0.1 + 0.9 * 0.05), 6);
    expect(cost("direct_byok", "some-new-model")).toBeCloseTo(0.3, 6);
    expect(cost("gateway_catalog", "deepseek/deepseek-v4.1-flash-1214")).toBeCloseTo(0.3, 6);
  });
});

describe("stripConvertMetadata", () => {
  it("removes the PDF metadata section and keeps the contents", () => {
    const md = "# a.pdf\n## Metadata\n- PDFFormatVersion=1.4\n- IsLinearized=false\n\n## Contents\n### Page 1\nHello";
    expect(stripConvertMetadata(md)).toBe("# a.pdf\n## Contents\n### Page 1\nHello");
  });
  it("leaves other markdown alone", () => {
    expect(stripConvertMetadata("# Sheet1\n| a |")).toBe("# Sheet1\n| a |");
  });
});

describe("cleanTitle", () => {
  it("tidies model output", () => {
    expect(cleanTitle('"Planning a garden."\n')).toBe("Planning a garden");
    expect(cleanTitle("<think>hmm</think>\nTitle: **Tomato feeding schedule**")).toBe("Tomato feeding schedule");
    expect(cleanTitle("   ")).toBeNull();
    expect(cleanTitle("x".repeat(80))?.length).toBe(60);
  });
});
