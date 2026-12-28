/**
 * Text from a PDF's own text layer, by pdf.js (unpdf's build of it for Workers). Every word the
 * PDF holds as text comes out, in reading order; tables come out as lines, without columns.
 *
 * Most PDFs people share were made on a computer (exports, invoices, statements, reports) and
 * read fully this way. A scan or photo has no text layer: `scanned` says so, and the caller can
 * try something else.
 *
 * pdf.js (1.4 MB) is uploaded as a module of its own, outside the bundle (wrangler.jsonc `rules`,
 * scripts/vendor-pdfjs.mjs), and imported on first use: it adds nothing to the Worker's startup.
 */

import type * as PdfJs from "unpdf/pdfjs";

/** Pages with fewer characters than this on average are treated as a scan. */
const MIN_CHARS_PER_PAGE = 10;

/** A variable, so the bundler leaves the import alone and it resolves to the uploaded module. */
const PDFJS_MODULE = "./vendor/pdfjs.mjs";

export interface PdfText {
  /** The text, each page headed `[Page n]` when there are several. Empty for a scan. */
  text: string;
  pages: number;
  /** True when (almost) nothing is text: a scan, or pages of images. */
  scanned: boolean;
}

export async function pdfText(bytes: Uint8Array): Promise<PdfText> {
  const pdfjs = (await import(/* @vite-ignore */ PDFJS_MODULE)) as typeof PdfJs;
  const task = pdfjs.getDocument({
    // pdf.js takes ownership of the buffer it is given: hand it a copy.
    data: new Uint8Array(bytes),
    // No font or CMap files to fetch in a Worker: pdf.js's built-in metrics for the standard
    // fonts are all text extraction needs. No WebAssembly compiled at run time.
    useSystemFonts: true,
    useWasm: false,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const content = await (await pdf.getPage(n)).getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
        .join("")
        .replace(/[ \t]+\n/g, "\n")
        .trim();
      pages.push(text);
    }
    const chars = pages.reduce((n, t) => n + t.replace(/\s+/g, "").length, 0);
    const scanned = chars < MIN_CHARS_PER_PAGE * Math.max(1, pdf.numPages);
    return {
      text: scanned ? "" : pages.map((t, i) => (pdf.numPages > 1 ? `[Page ${i + 1}]\n${t}` : t)).join("\n\n"),
      pages: pdf.numPages,
      scanned,
    };
  } finally {
    await task.destroy().catch(() => {});
  }
}
