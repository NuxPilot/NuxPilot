import { accountEmail, listIdentities } from "../../channels/identity";
import { sendDocument } from "../../channels/telegram";
import { chatMarkdown, CONTENT_TYPES, DOC_FORMATS, type DocFormat, type ExportDoc, fileBase, projectZip } from "../../export/documents";
import { markdownToDocx } from "../../export/docx";
import { documentHtml, markdownTitle } from "../../export/html";
import { htmlToPdf } from "../../export/pdf";
import { safePath } from "../../files";
import { MAX_BUNDLE_BYTES } from "../../portability/bundle";
import { Chat } from "../chat";
import { MAIN_CHAT_ID, MAX_EXPORT_SOURCE_BYTES } from "./types";
import { HubService } from "./service";

/** An export request the owner can fix (bad format, missing file); `status` is the HTTP status. */
class ExportError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Email providers refuse much past this. */
const MAX_EMAIL_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/** The Bot API's upload limit for documents. */
const MAX_TELEGRAM_FILE_BYTES = 50 * 1024 * 1024;

/** Reports, notes and chats as Markdown, HTML, PDF or Word; projects as zips. */
export class DocumentExports extends HubService {
  /** A workspace Markdown/text file or a chat, as a document to convert. Throws a message for the owner. */
  async #exportDoc(kind: string, ref: string): Promise<ExportDoc> {
    if (kind === "chat") {
      if (!this.hub.hasSubAgent(Chat, ref)) throw new ExportError(404, "That chat no longer exists.");
      const meta = this.hub.sql<{ title: string; created_at: number }>`SELECT title, created_at FROM chat_meta WHERE id = ${ref}`[0];
      const title = meta?.title ?? (ref === MAIN_CHAT_ID ? "Main" : "Chat");
      const messages = await (await this.hub.subAgent(Chat, ref)).getMessages();
      const markdown = chatMarkdown({ id: ref, title, createdAt: meta?.created_at ?? Date.now(), messages }, await this.hub.assistantName());
      return { title, markdown, baseName: fileBase(title) || "chat" };
    }
    if (kind === "file") {
      const path = safePath(ref);
      if (!/\.(md|markdown|txt)$/i.test(path)) throw new ExportError(400, "Only Markdown and text files can be converted.");
      const stat = await this.hub.files.stat(path);
      if (!stat?.isFile) throw new ExportError(404, "That file no longer exists.");
      if (stat.size > MAX_EXPORT_SOURCE_BYTES) throw new ExportError(413, "That file is too large to convert (over 2 MB).");
      const markdown = await this.hub.files.readText(path);
      const name = path.split("/").pop()!.replace(/\.[^.]+$/, "");
      return { title: markdownTitle(markdown, name), markdown, baseName: name };
    }
    throw new ExportError(400, "Export a file, a chat or a project.");
  }

  /** Render a document in one format. PDF needs Browser Run (the BROWSER binding). */
  async #renderDoc(doc: ExportDoc, format: DocFormat): Promise<{ body: Uint8Array | string; type: string; fileName: string }> {
    const fileName = `${doc.baseName}.${format}`;
    if (format === "md") return { body: doc.markdown, type: CONTENT_TYPES.md, fileName };
    if (format === "docx") {
      return { body: markdownToDocx({ title: doc.title, markdown: doc.markdown, author: await this.hub.assistantName() }), type: CONTENT_TYPES.docx, fileName };
    }
    const html = documentHtml({ title: doc.title, markdown: doc.markdown });
    if (format === "html") return { body: html, type: CONTENT_TYPES.html, fileName };
    if (!this.env.BROWSER) throw new ExportError(503, "PDF export needs Browser Run, which this instance doesn't have. Download Word or HTML instead, or print the HTML page to PDF.");
    try {
      return { body: await htmlToPdf(this.hub.browser, html, { title: doc.title }), type: CONTENT_TYPES.pdf, fileName };
    } catch (err) {
      console.error("[export] pdf failed", JSON.stringify({ error: String(err) }));
      throw new ExportError(502, "Could not make the PDF just now. Try again, or download Word or HTML instead.");
    }
  }

  /** One project as a zip: its folder, its chats as Markdown, and the sources its research cited. */
  async #projectExport(id: string): Promise<{ body: Uint8Array; type: string; fileName: string }> {
    const row = this.hub.projects.get(id);
    if (!row) throw new ExportError(404, "That project no longer exists.");
    const folder = this.hub.projects.folder(row);
    const files: { path: string; bytes: Uint8Array }[] = [];
    let total = 0;
    const walk = async (dir: string) => {
      const entries = await this.hub.files.readdir(dir).catch(() => []);
      for (const e of entries) {
        const path = `${dir}/${e.name}`;
        if (e.isDirectory) await walk(path);
        else if (e.isFile) {
          total += e.size;
          if (total > MAX_BUNDLE_BYTES) throw new ExportError(413, "This project's files are too large to zip (over 80 MB). Download big files from Files instead.");
          const bytes = await this.hub.files.read(path).catch(() => null);
          if (bytes) files.push({ path, bytes });
        }
      }
    };
    await walk(folder);
    const chats = [];
    for (const c of this.hub.sql<{ id: string; title: string; created_at: number }>`SELECT id, title, created_at FROM chat_meta WHERE project_id = ${id} ORDER BY created_at`) {
      if (!this.hub.hasSubAgent(Chat, c.id)) continue;
      chats.push({ id: c.id, title: c.title, createdAt: c.created_at, messages: await (await this.hub.subAgent(Chat, c.id)).getMessages() });
    }
    const body = projectZip({ project: { name: row.name, folder, instructions: row.instructions }, files, chats, assistant: await this.hub.assistantName() });
    return { body, type: CONTENT_TYPES.zip, fileName: `${row.slug}-${new Date().toISOString().slice(0, 10)}.zip` };
  }

  async #export(kind: string, ref: string, format: string) {
    if (!ref) throw new ExportError(400, "Say what to export.");
    if (kind === "project") return this.#projectExport(ref);
    if (!(DOC_FORMATS as readonly string[]).includes(format)) throw new ExportError(400, `Choose one of: ${DOC_FORMATS.join(", ")}.`);
    return this.#renderDoc(await this.#exportDoc(kind, ref), format as DocFormat);
  }

  async downloadResponse(url: URL): Promise<Response> {
    const q = url.searchParams;
    try {
      const out = await this.#export(q.get("kind") ?? "", q.get("ref") ?? "", q.get("format") ?? "pdf");
      // ?inline=1 opens HTML or PDF in the browser instead of downloading.
      const inline = q.get("inline") === "1" && (out.type === CONTENT_TYPES.html || out.type === CONTENT_TYPES.pdf);
      return new Response(out.body, {
        headers: {
          "content-type": out.type,
          "content-disposition": `${inline ? "inline" : "attachment"}; filename="${out.fileName.replace(/[^\w.-]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(out.fileName)}`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          // Exported HTML is served from the app's origin: no scripts, no outside requests but images.
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; sandbox",
        },
      });
    } catch (err) {
      const status = err instanceof ExportError ? err.status : 500;
      if (status === 500) console.error("[export] failed", JSON.stringify({ kind: q.get("kind"), format: q.get("format"), error: String(err) }));
      return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status });
    }
  }

  /** Where "Send to me" can deliver an export right now: email needs an address to send from, Telegram a linked account. */
  async exportDestinations(): Promise<{ email: boolean; telegram: boolean }> {
    return {
      email: Boolean(this.hub.notices.emailSender() && (await accountEmail(this.env, this.hub.name))),
      telegram: Boolean(this.hub.channelStore.telegramSettings() && (await this.#ownerTelegram())),
    };
  }

  /** The owner's linked Telegram account (most recently used first). In a private chat its user id is the chat id. */
  async #ownerTelegram() {
    const accounts = (await listIdentities(this.env, this.hub.name)).filter((a) => a.platform === "telegram");
    return accounts.sort((a, b) => (b.lastInboundAt ?? 0) - (a.lastInboundAt ?? 0))[0] ?? null;
  }

  /** Send an export to the owner as a file: by email (their account address) or to their Telegram. */
  async sendExport(kind: string, ref: string, format: string, to: "email" | "telegram"): Promise<{ to: string; fileName: string }> {
    if (to !== "email" && to !== "telegram") throw new Error("Send it by email or Telegram.");
    // Check the destination before doing the work.
    const from = to === "email" ? this.hub.notices.emailSender() : null;
    const address = to === "email" ? await accountEmail(this.env, this.hub.name) : null;
    const telegram = to === "telegram" ? this.hub.channelStore.telegramSettings() : null;
    const account = to === "telegram" ? await this.#ownerTelegram() : null;
    if (to === "email" && !from) throw new Error("Email isn't set up yet: send your assistant an email once, then try again.");
    if (to === "email" && !address) throw new Error("Your account has no email address to send to.");
    if (to === "telegram" && !telegram) throw new Error("Telegram isn't connected. Connect it in Settings → Channels.");
    if (to === "telegram" && !account) throw new Error("Your Telegram account isn't linked yet. Message your bot once and approve the code in Settings → Channels.");

    let out: { body: Uint8Array | string; type: string; fileName: string };
    try {
      out = await this.#export(kind, ref, format);
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : String(err), { cause: err });
    }
    const bytes = typeof out.body === "string" ? new TextEncoder().encode(out.body) : out.body;
    const name = await this.hub.assistantName();
    const type = out.type.split(";")[0]!;

    if (to === "telegram") {
      if (bytes.byteLength > MAX_TELEGRAM_FILE_BYTES) throw new Error("That export is too large for Telegram (over 50 MB). Download it instead.");
      await sendDocument(telegram!.token, account!.platformUserId, { bytes, fileName: out.fileName, type }, `${out.fileName}, from ${name}`);
      return { to: account!.display ? `Telegram (${account!.display})` : "Telegram", fileName: out.fileName };
    }
    if (bytes.byteLength > MAX_EMAIL_ATTACHMENT_BYTES) throw new Error("That export is too large to email (over 20 MB). Download it instead.");
    await this.env.EMAIL.send({
      from: { email: from!, name },
      to: address!,
      subject: `${name}: ${out.fileName}`,
      text: `Here is the export you asked for: ${out.fileName}.\n\n— ${name}`,
      attachments: [{ disposition: "attachment", filename: out.fileName, type, content: bytes }],
    });
    return { to: address!, fileName: out.fileName };
  }
}
