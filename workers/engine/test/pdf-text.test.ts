import { describe, expect, it } from "vitest";
import { pdfText } from "../src/pdf-text";
import { makePdf } from "./pdf-fixture";

describe("pdfText", () => {
  it("reads every page's text layer, code-like words included, with page headings", async () => {
    const pdf = makePdf([
      ["Quarterly statement for account 1234", "See docs/PLAN.md and @cloudflare/think (getModel)."],
      ["Item        Amount", "Hosting     5.00 USD", "Total due   5.00 USD"],
    ]);
    const r = await pdfText(pdf);
    expect(r).toMatchObject({ pages: 2, scanned: false });
    expect(r.text).toContain("[Page 1]");
    expect(r.text).toContain("docs/PLAN.md and @cloudflare/think (getModel).");
    expect(r.text).toContain("[Page 2]");
    expect(r.text).toContain("Total due");
  });

  it("leaves no page heading on a one-page document", async () => {
    const r = await pdfText(makePdf([["Just one page of text, long enough to count."]]));
    expect(r.text).toBe("Just one page of text, long enough to count.");
  });

  it("calls pages without text a scan", async () => {
    expect(await pdfText(makePdf([null, null]))).toEqual({ text: "", pages: 2, scanned: true });
  });

  it("throws on something that isn't a PDF", async () => {
    await expect(pdfText(new TextEncoder().encode("not a pdf"))).rejects.toThrow();
  });
});
