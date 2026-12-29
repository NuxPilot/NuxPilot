import type { Browser } from "agents/browser";

/**
 * HTML → PDF in the hub's Browser Run Chromium, over CDP: a fresh tab of its own (not a chat's),
 * the document set as its content (no navigation, so nothing is fetched), printed, then closed.
 * Locked to one export at a time so they don't fight over the connection.
 */
export async function htmlToPdf(browser: Browser, html: string, opts: { title?: string; timeoutMs?: number } = {}): Promise<Uint8Array> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("PDF export timed out")), opts.timeoutMs ?? 90_000);
  });
  try {
    return await Promise.race([print(browser, html, opts.title ?? ""), limit]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function print(browser: Browser, html: string, title: string): Promise<Uint8Array> {
  const session = browser.session({ scope: "export", lock: true });
  let targetId: string | null = null;
  try {
    const created = (await session.send({ method: "Target.createTarget", params: { url: "about:blank" } })) as { targetId: string };
    targetId = created.targetId;
    const { sessionId } = await session.attachToTarget({ targetId, timeoutMs: 15_000 });
    const tree = (await session.send({ method: "Page.getFrameTree", sessionId })) as { frameTree: { frame: { id: string } } };
    await session.send({ method: "Page.setDocumentContent", sessionId, params: { frameId: tree.frameTree.frame.id, html } });
    const { data } = (await session.send({
      method: "Page.printToPDF",
      sessionId,
      timeoutMs: 60_000,
      params: {
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: "<span></span>",
        // Page numbers bottom right; the title bottom left.
        footerTemplate: `<div style="font-size:8px;color:#6a8097;width:100%;padding:0 16mm;display:flex;justify-content:space-between"><span>${title
          .replace(/[<>&"]/g, "")
          .slice(0, 100)}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
      },
    })) as { data: string };
    return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  } finally {
    if (targetId) await session.send({ method: "Target.closeTarget", params: { targetId } }).catch(() => {});
    await session.close();
  }
}
