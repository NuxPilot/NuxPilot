import { writeFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { bibtex, chatMarkdown, collectSources, projectZip, reportSources } from "../src/export/documents";
import { markdownToDocx } from "../src/export/docx";
import { documentHtml, markdownTitle } from "../src/export/html";

const REPORT = `# Heat pump running costs

> What will a heat pump cost to run in the UK in 2027?

_Researched by Pilot on 2026-12-24 from 2 sources._

## Summary

Cheaper than gas for **most** homes, *if* the tariff is right. See [Ofgem](https://www.ofgem.gov.uk/caps).

## Findings

1. Prices fall
   - nested bullet with \`code\`
2. Second point

| Fuel | p/kWh |
| --- | --- |
| Gas | 6.3 |
| Electric | 24.5 |

\`\`\`
COP = heat out / power in
\`\`\`

---

<script>alert(1)</script>

## Sources

1. [Energy price cap](https://www.ofgem.gov.uk/caps)
2. [Heat pump & efficiency {data}](https://example.org/hp?x=1&y=2)
`;

/** Open and close tags balance: a cheap well-formedness check (no XML parser in Node). */
function balanced(xml: string): boolean {
  const stack: string[] = [];
  for (const m of xml.replace(/<\?[^>]*\?>/g, "").matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/g)) {
    const [, close, name, self] = m;
    if (self) continue;
    if (close) {
      if (stack.pop() !== name) return false;
    } else stack.push(name!);
  }
  return stack.length === 0;
}

describe("export: HTML", () => {
  it("renders a standalone page and never passes raw HTML through", () => {
    const html = documentHtml({ title: "A <b>title</b>", markdown: REPORT });
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain("<title>A &lt;b&gt;title&lt;/b&gt;</title>");
    expect(html).toContain("<table>");
    expect(html).toContain('<a href="https://www.ofgem.gov.uk/caps" rel="noopener noreferrer nofollow">');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("takes the title from the first heading", () => {
    expect(markdownTitle(REPORT, "x")).toBe("Heat pump running costs");
    expect(markdownTitle("no heading", "fallback")).toBe("fallback");
  });
});

it("export: pictures from other sites are links, so opening the file calls nobody", () => {
  const html = documentHtml({ title: "T", markdown: "![a <b>](https://evil.test/?d=secret)\n\n![in](data:image/png;base64,AAAA)" });
  expect(html).not.toMatch(/<img[^>]*evil/);
  expect(html).toContain('<a href="https://evil.test/?d=secret"');
  expect(html).toContain('<img src="data:image/png;base64,AAAA"');
});

describe("export: Word", () => {
  const files = unzipSync(markdownToDocx({ title: "Heat pumps & costs", markdown: REPORT, author: "Pilot", date: new Date("2026-12-24T10:00:00Z") }));
  const doc = strFromU8(files["word/document.xml"]!);

  it("has the parts Word needs, all well-formed", () => {
    for (const part of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/numbering.xml", "word/_rels/document.xml.rels", "docProps/core.xml"]) {
      expect(files[part], part).toBeDefined();
      expect(balanced(strFromU8(files[part]!)), part).toBe(true);
    }
    expect(strFromU8(files["docProps/core.xml"]!)).toContain("<dc:title>Heat pumps &amp; costs</dc:title>");
  });

  it("maps headings, emphasis, lists, tables, code and links", () => {
    expect(doc).toContain('<w:pStyle w:val="Heading1"/>');
    expect(doc).toContain('<w:pStyle w:val="Heading2"/>');
    expect(doc).toMatch(/<w:b\/><\/w:rPr><w:t xml:space="preserve">most<\/w:t>/);
    expect(doc).toMatch(/<w:i\/><\/w:rPr><w:t xml:space="preserve">if<\/w:t>/);
    expect(doc).toContain('<w:pStyle w:val="Quote"/>');
    // A numbered list (its own w:num, from 2) with a nested bullet (w:num 1, level 1).
    expect(doc).toContain('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr>');
    expect(doc).toContain('<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr>');
    expect(doc).toContain('<w:rStyle w:val="CodeChar"/>');
    expect(doc).toContain("<w:tbl>");
    expect(doc).toContain("<w:tblHeader/>");
    expect(doc).toContain('<w:pStyle w:val="CodeBlock"/>');
    expect(doc).toContain("COP = heat out / power in");
    // Raw HTML comes through as text, escaped.
    expect(doc).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    const rels = strFromU8(files["word/_rels/document.xml.rels"]!);
    expect(rels).toContain('Target="https://example.org/hp?x=1&amp;y=2" TargetMode="External"');
    expect(doc).toMatch(/<w:hyperlink r:id="rLink\d+" w:history="1">/);
  });

  it("restarts each numbered list", () => {
    const two = strFromU8(unzipSync(markdownToDocx({ title: "t", markdown: "1. a\n2. b\n\ntext\n\n5. c\n6. d\n" }))["word/numbering.xml"]!);
    expect(two).toContain('<w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>');
    expect(two).toContain('<w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/>');
  });

  it("writes a sample for a manual check when asked", () => {
    const dir = process.env.EXPORT_SAMPLE_DIR;
    if (!dir) return;
    writeFileSync(`${dir}/sample.docx`, markdownToDocx({ title: "Sample", markdown: REPORT, author: "Pilot" }));
    writeFileSync(`${dir}/sample.html`, documentHtml({ title: "Sample", markdown: REPORT }));
  });
});

describe("export: sources", () => {
  it("reads a report's sources and merges them across reports", () => {
    expect(reportSources(REPORT)).toEqual([
      { title: "Energy price cap", url: "https://www.ofgem.gov.uk/caps" },
      { title: "Heat pump & efficiency {data}", url: "https://example.org/hp?x=1&y=2" },
    ]);
    const merged = collectSources([
      { path: "/workspace/projects/p/a.md", markdown: REPORT },
      { path: "/workspace/projects/p/b.md", markdown: "# B\n\n## Sources\n\n1. [Cap again](https://www.ofgem.gov.uk/caps)\n" },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.citedIn).toEqual(["/workspace/projects/p/a.md", "/workspace/projects/p/b.md"]);
    expect(reportSources("# No sources here")).toEqual([]);
  });

  it("writes BibTeX with escaped titles and unique keys", () => {
    const bib = bibtex(
      [
        { title: "Heat pump & efficiency {data}", url: "https://example.org/a", citedIn: [] },
        { title: "Heat pump guide", url: "https://example.org/b", citedIn: [] },
      ],
      new Date("2026-12-24T00:00:00Z"),
    );
    expect(bib).toContain("@online{example-heat,");
    expect(bib).toContain("@online{example-heat-2,");
    expect(bib).toContain("title = {Heat pump \\& efficiency \\{data\\}}");
    expect(bib).toContain("urldate = {2026-12-24}");
  });
});

describe("export: chats and projects", () => {
  const chat = {
    id: "abc123",
    title: "Running costs",
    createdAt: Date.parse("2026-12-20T09:00:00Z"),
    messages: [
      { id: "1", role: "user", parts: [{ type: "text", text: "How much?" }] },
      { id: "2", role: "assistant", parts: [{ type: "tool-web_search", input: {} }, { type: "text", text: "About £900 a year." }] },
      { id: "3", role: "system", parts: [{ type: "text", text: "hidden" }] },
    ],
  };

  it("writes a transcript with the assistant's name and no tool calls", () => {
    const text = chatMarkdown(chat, "Pilot", new Date("2026-12-24T00:00:00Z"));
    expect(text).toContain("# Running costs");
    expect(text).toContain("_Chat with Pilot, started 2026-12-20. Exported 2026-12-24._");
    expect(text).toContain("### You\n\nHow much?");
    expect(text).toContain("### Pilot\n\nAbout £900 a year.");
    expect(text).not.toContain("hidden");
    expect(text).not.toContain("web_search");
  });

  it("zips a project's files, chats and sources", () => {
    const zip = unzipSync(
      projectZip({
        project: { name: "Heat pumps", folder: "/workspace/projects/heat-pumps", instructions: "UK only." },
        files: [{ path: "/workspace/projects/heat-pumps/2026-12-24-costs.md", bytes: new TextEncoder().encode(REPORT) }],
        chats: [chat, { ...chat, id: "def456" }],
        assistant: "Pilot",
        now: new Date("2026-12-24T00:00:00Z"),
      }),
    );
    expect(Object.keys(zip).sort()).toEqual([
      "README.md",
      "chats/running-costs-def456.md",
      "chats/running-costs.md",
      "files/2026-12-24-costs.md",
      "project.json",
      "sources.bib",
      "sources.json",
    ]);
    expect(JSON.parse(strFromU8(zip["sources.json"]!))).toHaveLength(2);
    expect(strFromU8(zip["README.md"]!)).toContain("UK only.");
    expect(JSON.parse(strFromU8(zip["project.json"]!))).toMatchObject({ name: "Heat pumps", instructions: "UK only." });
  });
});
