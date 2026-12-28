import { approvalLine, readApproval } from "@nuxpilot/shared";
import { strToU8, zipSync, type Zippable } from "fflate";
import { slugify } from "../projects";

/** What can be exported as a document, and in which formats. */
export const DOC_FORMATS = ["md", "html", "pdf", "docx"] as const;
export type DocFormat = (typeof DOC_FORMATS)[number];

export const CONTENT_TYPES: Record<DocFormat | "zip", string> = {
  md: "text/markdown; charset=utf-8",
  html: "text/html; charset=utf-8",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  zip: "application/zip",
};

/** A Markdown document to export: a workspace file (a research report, a note) or a chat. */
export interface ExportDoc {
  title: string;
  markdown: string;
  /** File name without extension. */
  baseName: string;
}

export interface ChatForExport {
  id: string;
  title: string;
  createdAt: number;
  messages: unknown[];
}

/** Plain text of a UIMessage's text parts. Tool calls and reasoning are left out. */
export function messageText(m: unknown): string {
  const parts = ((m as { parts?: { type: string; text?: string }[] }).parts ?? []) as { type: string; text?: string }[];
  const text = parts
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("")
    .trim();
  // A connector's raw answer, handed over after an approval, isn't something the owner wrote.
  const approval = (m as { role?: string }).role === "user" ? readApproval(text) : null;
  return approval ? approvalLine(approval) : text;
}

/** A readable transcript: who said what, in order. */
export function chatMarkdown(chat: ChatForExport, assistant = "Assistant", now = new Date()): string {
  const lines = [`# ${chat.title}`, "", `_Chat with ${assistant}, started ${dateText(chat.createdAt)}. Exported ${dateText(now.getTime())}._`, ""];
  for (const m of chat.messages) {
    const role = (m as { role?: string }).role;
    const text = messageText(m);
    if (!text || (role !== "user" && role !== "assistant")) continue;
    lines.push(`### ${role === "user" ? "You" : assistant}`, "", text, "");
  }
  return lines.join("\n");
}

const dateText = (t: number) => new Date(t).toISOString().slice(0, 10);

/** A safe download name: "Heat pump costs" → "heat-pump-costs". */
export const fileBase = (title: string) => slugify(title, 60);

// ---- Sources from research reports --------------------------------------------------------------

export interface Source {
  title: string;
  url: string;
  /** Workspace paths of the reports that cite it. */
  citedIn: string[];
}

/** The numbered links under a report's "## Sources" heading. */
export function reportSources(markdown: string): { title: string; url: string }[] {
  const at = markdown.search(/^##\s+Sources\s*$/m);
  if (at < 0) return [];
  const section = markdown.slice(at).split(/\n(?=#{1,2}\s)/)[0] ?? "";
  const out: { title: string; url: string }[] = [];
  for (const m of section.matchAll(/^\s*\d+\.\s+\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/gm)) out.push({ title: m[1]!.trim(), url: m[2]! });
  return out;
}

/** Every distinct source across reports, in first-seen order. */
export function collectSources(reports: { path: string; markdown: string }[]): Source[] {
  const byUrl = new Map<string, Source>();
  for (const r of reports) {
    for (const s of reportSources(r.markdown)) {
      const known = byUrl.get(s.url);
      if (known) {
        if (!known.citedIn.includes(r.path)) known.citedIn.push(r.path);
      } else byUrl.set(s.url, { title: s.title || s.url, url: s.url, citedIn: [r.path] });
    }
  }
  return [...byUrl.values()];
}

/** BibTeX @online entries, for reference managers (Zotero, Mendeley, LaTeX). */
export function bibtex(sources: Source[], accessed = new Date()): string {
  const esc = (s: string) => s.replace(/([{}\\%#&$_^~])/g, "\\$1");
  const used = new Set<string>();
  return sources
    .map((s) => {
      let host = "source";
      try {
        host = new URL(s.url).hostname.replace(/^www\./, "").split(".")[0] || "source";
      } catch {}
      const word = slugify(s.title, 20).split("-")[0] || "web";
      let key = `${host}-${word}`.replace(/[^a-z0-9-]/gi, "");
      for (let n = 2; used.has(key); n++) key = `${host}-${word}-${n}`;
      used.add(key);
      return `@online{${key},\n  title = {${esc(s.title)}},\n  url = {${s.url}},\n  urldate = {${accessed.toISOString().slice(0, 10)}}\n}`;
    })
    .join("\n\n")
    .concat(sources.length ? "\n" : "");
}

// ---- Project zip ----------------------------------------------------------------------------------

export interface ProjectForExport {
  name: string;
  folder: string;
  instructions: string;
}

/**
 * One project as a zip: its folder's files, its chats as Markdown, and the sources its research
 * cited (JSON and BibTeX). Everything is readable without the app.
 */
export function projectZip(opts: {
  project: ProjectForExport;
  files: { path: string; bytes: Uint8Array }[];
  chats: ChatForExport[];
  assistant: string;
  now?: Date;
}): Uint8Array {
  const now = opts.now ?? new Date();
  const { project } = opts;
  const z: Zippable = {};
  const reports: { path: string; markdown: string }[] = [];
  for (const f of opts.files) {
    const rel = f.path.startsWith(`${project.folder}/`) ? f.path.slice(project.folder.length + 1) : f.path.replace(/^\/+/, "");
    z[`files/${rel}`] = [f.bytes, { level: /\.(png|jpe?g|gif|webp|pdf|zip|docx|xlsx)$/i.test(rel) ? 0 : 6 }];
    if (/\.md$/i.test(rel)) reports.push({ path: f.path, markdown: new TextDecoder().decode(f.bytes) });
  }
  const usedNames = new Set<string>();
  for (const c of opts.chats) {
    let name = fileBase(c.title) || "chat";
    if (usedNames.has(name)) name = `${name}-${c.id.slice(0, 6)}`;
    usedNames.add(name);
    z[`chats/${name}.md`] = strToU8(chatMarkdown(c, opts.assistant, now));
  }
  const sources = collectSources(reports);
  z["sources.json"] = strToU8(JSON.stringify(sources, null, 2));
  z["sources.bib"] = strToU8(bibtex(sources, now));
  z["project.json"] = strToU8(
    JSON.stringify({ name: project.name, folder: project.folder, instructions: project.instructions, exportedAt: now.toISOString() }, null, 2),
  );
  z["README.md"] = strToU8(
    [
      `# ${project.name}`,
      "",
      `Exported from ${opts.assistant} on ${dateText(now.getTime())}.`,
      "",
      `- files/: everything in ${project.folder} (research reports, notes, uploads)`,
      `- chats/: ${opts.chats.length} chat${opts.chats.length === 1 ? "" : "s"} as Markdown`,
      `- sources.json and sources.bib: the ${sources.length} distinct source${sources.length === 1 ? "" : "s"} its research cited`,
      ...(project.instructions ? ["", "## Project instructions", "", project.instructions] : []),
      "",
    ].join("\n"),
  );
  return zipSync(z, { level: 6 });
}
