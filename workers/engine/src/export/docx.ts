import { strToU8, zipSync } from "fflate";
import { md } from "./html";

type Token = ReturnType<typeof md.parse>[number];

/**
 * Markdown → a Word document (.docx), written directly as Office Open XML: headings, paragraphs,
 * bold/italic/strike/code, links, bullet and numbered lists (nested), quotes, code blocks, tables
 * and rules. Built-in style names (Heading 1, Quote, ...) so Word's navigation pane and table of
 * contents work, and the owner can restyle it.
 */

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** Text for XML: escaped, without the control characters XML 1.0 forbids. */
const xml = (s: string) =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

interface RunStyle {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
}

function run(text: string, s: RunStyle, extra = ""): string {
  if (!text) return "";
  const props = [
    extra,
    s.bold ? "<w:b/>" : "",
    s.italic ? "<w:i/>" : "",
    s.strike ? "<w:strike/>" : "",
    s.code ? '<w:rStyle w:val="CodeChar"/>' : "",
  ].join("");
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
}

class DocxWriter {
  body: string[] = [];
  links: string[] = [];
  /** Numbered lists each get their own w:num so they start again at 1 (or their `start`). */
  numbered: { start: number }[] = [];
  #lists: { numId: number }[] = [];
  #itemFirstPara: boolean[] = [];
  #quote = 0;

  linkId(href: string): string {
    this.links.push(href);
    return `rLink${this.links.length}`;
  }

  /** Inline tokens → runs (and hyperlinks). */
  inline(children: Token[] | null, base: RunStyle = {}): string {
    const out: string[] = [];
    const style: RunStyle = { ...base };
    let link: { id: string; runs: string[] } | null = null;
    const push = (r: string) => (link ? link.runs.push(r) : out.push(r));
    for (const t of children ?? []) {
      switch (t.type) {
        case "text":
          push(run(t.content, style, link ? '<w:rStyle w:val="Hyperlink"/>' : ""));
          break;
        case "code_inline":
          push(run(t.content, { ...style, code: true }));
          break;
        case "strong_open":
          style.bold = true;
          break;
        case "strong_close":
          style.bold = base.bold;
          break;
        case "em_open":
          style.italic = true;
          break;
        case "em_close":
          style.italic = base.italic;
          break;
        case "s_open":
          style.strike = true;
          break;
        case "s_close":
          style.strike = false;
          break;
        case "softbreak":
          push(run(" ", style));
          break;
        case "hardbreak":
          push("<w:r><w:br/></w:r>");
          break;
        case "image":
          push(run(t.content ? `[${t.content}]` : "[image]", { ...style, italic: true }));
          break;
        case "link_open": {
          const href = String(t.attrGet("href") ?? "");
          // Only web and mail links become hyperlinks; anything else stays plain text.
          link = /^(https?:|mailto:)/i.test(href) ? { id: this.linkId(href), runs: [] } : null;
          break;
        }
        case "link_close":
          if (link) out.push(`<w:hyperlink r:id="${link.id}" w:history="1">${link.runs.join("")}</w:hyperlink>`);
          link = null;
          break;
        default:
          if (t.content) push(run(t.content, style));
      }
    }
    if (link) out.push(...link.runs);
    return out.join("");
  }

  /** Paragraph properties from where we are: list item, quote. */
  #paraProps(style?: string): string {
    const parts: string[] = [];
    if (style) parts.push(`<w:pStyle w:val="${style}"/>`);
    const depth = this.#lists.length;
    if (depth) {
      const first = this.#itemFirstPara[depth - 1];
      if (first) {
        this.#itemFirstPara[depth - 1] = false;
        if (!style) parts.unshift('<w:pStyle w:val="ListParagraph"/>');
        parts.push(`<w:numPr><w:ilvl w:val="${Math.min(depth - 1, 8)}"/><w:numId w:val="${this.#lists[depth - 1]!.numId}"/></w:numPr>`);
      } else {
        // A later paragraph in the same item lines up with the item's text.
        parts.push(`<w:ind w:left="${720 * depth}"/>`);
      }
    } else if (this.#quote && !style) {
      parts.unshift('<w:pStyle w:val="Quote"/>');
    }
    return parts.length ? `<w:pPr>${parts.join("")}</w:pPr>` : "";
  }

  para(content: string, style?: string) {
    this.body.push(`<w:p>${this.#paraProps(style)}${content}</w:p>`);
  }

  write(tokens: Token[]) {
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      switch (t.type) {
        case "heading_open": {
          const level = Number(t.tag.slice(1));
          this.para(this.inline(tokens[i + 1]!.children), `Heading${Math.min(level, 6)}`);
          i += 2;
          break;
        }
        case "paragraph_open":
          this.para(this.inline(tokens[i + 1]!.children));
          i += 2;
          break;
        case "bullet_list_open":
          this.#lists.push({ numId: 1 });
          break;
        case "ordered_list_open":
          this.numbered.push({ start: Number(t.attrGet("start") ?? 1) || 1 });
          this.#lists.push({ numId: this.numbered.length + 1 });
          break;
        case "bullet_list_close":
        case "ordered_list_close":
          this.#lists.pop();
          break;
        case "list_item_open":
          this.#itemFirstPara[this.#lists.length - 1] = true;
          break;
        case "blockquote_open":
          this.#quote++;
          break;
        case "blockquote_close":
          this.#quote--;
          break;
        case "fence":
        case "code_block": {
          const lines = t.content.replace(/\n$/, "").split("\n");
          const runs = lines.map((l, n) => `${n ? "<w:r><w:br/></w:r>" : ""}${run(l || " ", {})}`).join("");
          this.para(runs, "CodeBlock");
          break;
        }
        case "hr":
          this.body.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D0D7DE"/></w:pBdr></w:pPr></w:p>');
          break;
        case "table_open":
          i = this.#table(tokens, i);
          break;
        default:
          break;
      }
    }
  }

  /** A table from table_open to table_close; returns the index of table_close. */
  #table(tokens: Token[], start: number): number {
    const rows: string[] = [];
    let cells: string[] = [];
    let header = false;
    let i = start + 1;
    for (; i < tokens.length && tokens[i]!.type !== "table_close"; i++) {
      const t = tokens[i]!;
      if (t.type === "thead_open") header = true;
      else if (t.type === "thead_close") header = false;
      else if (t.type === "tr_open") cells = [];
      else if (t.type === "tr_close") {
        rows.push(`<w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.join("")}</w:tr>`);
      } else if (t.type === "th_open" || t.type === "td_open") {
        const inline = tokens[i + 1]?.type === "inline" ? tokens[i + 1]!.children : null;
        const shade = t.type === "th_open" ? '<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F6F8FA"/></w:tcPr>' : "";
        cells.push(`<w:tc>${shade}<w:p>${this.inline(inline, { bold: t.type === "th_open" })}</w:p></w:tc>`);
      }
    }
    this.body.push(
      `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr>${rows.join("")}</w:tbl>`,
      // Word needs a paragraph between a table and whatever follows.
      "<w:p/>",
    );
    return i;
  }
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="160"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:color w:val="0D1117"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="2" w:color="D8DEE4"/></w:pBdr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/><w:color w:val="0D1117"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="heading 4"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="3"/></w:pPr><w:rPr><w:b/><w:i/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading5"><w:name w:val="heading 5"/><w:basedOn w:val="Heading4"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="4"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading6"><w:name w:val="heading 6"/><w:basedOn w:val="Heading4"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="5"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="60"/><w:contextualSpacing/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="567"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="D0D7DE"/></w:pBdr></w:pPr><w:rPr><w:color w:val="57606A"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F6F8FA"/><w:spacing w:after="160" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/></w:rPr></w:style>
  <w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/><w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/></w:rPr></w:style>
  <w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0969DA"/><w:u w:val="single"/></w:rPr></w:style>
  <w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="D0D7DE"/><w:left w:val="single" w:sz="4" w:color="D0D7DE"/><w:bottom w:val="single" w:sz="4" w:color="D0D7DE"/><w:right w:val="single" w:sz="4" w:color="D0D7DE"/><w:insideH w:val="single" w:sz="4" w:color="D0D7DE"/><w:insideV w:val="single" w:sz="4" w:color="D0D7DE"/></w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:pPr><w:spacing w:after="0"/></w:pPr></w:style>
</w:styles>`;

const BULLETS = ["•", "◦", "▪"];
const NUM_FORMATS = ["decimal", "lowerLetter", "lowerRoman"];

function numbering(numbered: { start: number }[]): string {
  const levels = (kind: "bullet" | "number") =>
    Array.from({ length: 9 }, (_, l) => {
      const ind = `<w:pPr><w:ind w:left="${720 * (l + 1)}" w:hanging="360"/></w:pPr>`;
      return kind === "bullet"
        ? `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${BULLETS[l % 3]}"/><w:lvlJc w:val="left"/>${ind}</w:lvl>`
        : `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${NUM_FORMATS[l % 3]}"/><w:lvlText w:val="%${l + 1}."/><w:lvlJc w:val="left"/>${ind}</w:lvl>`;
    }).join("");
  const nums = numbered
    .map((n, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${n.start}"/></w:lvlOverride></w:num>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}>
  <w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels("bullet")}</w:abstractNum>
  <w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels("number")}</w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${nums}
</w:numbering>`;
}

/** Build the .docx bytes for a Markdown document. */
export function markdownToDocx(opts: { title: string; markdown: string; author?: string; date?: Date }): Uint8Array {
  const w = new DocxWriter();
  w.write(md.parse(opts.markdown, {}));
  if (!w.body.length) w.body.push("<w:p/>");

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W} ${R}><w:body>${w.body.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
${w.links.map((href, i) => `  <Relationship Id="rLink${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(href)}" TargetMode="External"/>`).join("\n")}
</Relationships>`;

  const when = (opts.date ?? new Date()).toISOString().replace(/\.\d+Z$/, "Z");
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${xml(opts.title)}</dc:title>
  <dc:creator>${xml(opts.author ?? "")}</dc:creator>
  <dcterms:created xsi:type="dcterms:W3CDTF">${when}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${when}</dcterms:modified>
</cp:coreProperties>`;

  return zipSync(
    {
      "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`),
      "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`),
      "word/document.xml": strToU8(documentXml),
      "word/styles.xml": strToU8(STYLES),
      "word/numbering.xml": strToU8(numbering(w.numbered)),
      "word/_rels/document.xml.rels": strToU8(rels),
      "docProps/core.xml": strToU8(core),
    },
    { level: 6 },
  );
}
