import { pdfText } from "./pdf-text";
import type { StoredFiles } from "./stored-files";
import { WORKSPACE_ROOT } from "./files";
import { ensureVectorTable, fuseRanks, type VectorIndex } from "./vectors";

/**
 * Full-text index of the shared workspace, kept in the hub's SQLite (FTS5, BM25 ranking).
 *
 * Indexing is incremental and lazy: a search first re-indexes files whose size or mtime changed
 * (at most once per REFRESH_MS), so files written by any chat, uploaded by the owner, or evicted
 * attachments become searchable without hooks. Text files are read as-is; PDFs and Office
 * documents go through Workers AI Markdown conversion.
 */

type Sql = <T = Record<string, string | number | boolean | null>>(strings: TemplateStringsArray, ...values: unknown[]) => T[];
/** Reads through pointers, so PDFs and Office files kept in R2 are indexed too. */
type IndexFiles = Pick<StoredFiles, "read" | "readText" | "readdir">;

const REFRESH_MS = 30_000;
const MAX_FILES = 2_000;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_CONVERT_BYTES = 10 * 1024 * 1024;
const CHUNK_CHARS = 1_500;
const CHUNK_OVERLAP = 200;

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|xml|html?|css|js|mjs|ts|tsx|jsx|vue|py|rb|go|rs|java|kt|c|h|cpp|sh|sql|log|ini|env\.example)$/i;
// Formats Workers AI toMarkdown converts. It needs the MIME type on the Blob.
const CONVERT_MIME: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  odt: "application/vnd.oasis.opendocument.text",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroenabled.12",
  xlsb: "application/vnd.ms-excel.sheet.binary.macroenabled.12",
  xls: "application/vnd.ms-excel",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  numbers: "application/vnd.apple.numbers",
};
const CONVERT_EXT = new RegExp(`\\.(${Object.keys(CONVERT_MIME).join("|")})$`, "i");
const SKIP_DIRS = new Set(["node_modules", ".git"]);

export interface SearchHit {
  path: string;
  snippet: string;
  score: number;
  /** Found by its words, by its meaning, or both. */
  how?: "words" | "meaning" | "both";
}

export class DocIndex {
  #lastRefresh = 0;
  #refreshing?: Promise<{ indexed: number; removed: number; files: number }>;

  constructor(
    private readonly sql: Sql,
    private readonly files: IndexFiles,
    private readonly ai: Ai,
    /** Search by meaning as well as words, when this instance can embed text. */
    private readonly vectors?: VectorIndex,
  ) {}

  init() {
    this.sql`CREATE TABLE IF NOT EXISTS doc_files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL, status TEXT NOT NULL, indexed_at INTEGER NOT NULL)`;
    this.sql`CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks USING fts5(path UNINDEXED, chunk UNINDEXED, content, tokenize = 'porter unicode61')`;
    ensureVectorTable(this.sql);
  }

  /** A file's chunks leave the index: their vectors first, while the rows still say which they are. */
  #dropChunks(path: string) {
    this.sql`DELETE FROM vec WHERE kind = 'doc' AND id IN (SELECT rowid FROM doc_chunks WHERE path = ${path})`;
    this.sql`DELETE FROM doc_chunks WHERE path = ${path}`;
  }

  /** Bring the index up to date (throttled unless forced). */
  refresh(force = false) {
    if (!force && Date.now() - this.#lastRefresh < REFRESH_MS) return Promise.resolve({ indexed: 0, removed: 0, files: -1 });
    this.#refreshing ??= this.#refresh(force).finally(() => {
      this.#lastRefresh = Date.now();
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  /** Forget files that are gone. Reads no file, so it is cheap enough for every look at the count. */
  async prune(): Promise<void> {
    if (this.#refreshing) return void (await this.#refreshing);
    const here = new Set((await this.#walk(WORKSPACE_ROOT)).map((f) => f.path));
    for (const { path } of this.sql<{ path: string }>`SELECT path FROM doc_files`) if (!here.has(path)) this.#forget(path);
  }

  #forget(path: string) {
    this.#dropChunks(path);
    this.sql`DELETE FROM doc_files WHERE path = ${path}`;
  }

  /** `under`: only files whose path starts with it (a folder path ending in "/"). */
  async search(query: string, limit = 8, under?: string): Promise<SearchHit[]> {
    await this.refresh();
    const match = toFtsQuery(query);
    const prefix = under ? `${under.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : "%";
    type Row = { id: number; path: string; snippet: string; score: number };
    const byWords = match
      ? this.sql<Row>`
          SELECT rowid AS id, path, snippet(doc_chunks, 2, '«', '»', ' … ', 24) AS snippet, bm25(doc_chunks) AS score
          FROM doc_chunks WHERE doc_chunks MATCH ${match} AND path LIKE ${prefix} ESCAPE '\\' ORDER BY score LIMIT ${Math.min(limit * 3, 60)}`
      : [];
    const byMeaning: Row[] = [];
    const q = this.vectors ? await this.vectors.embedQuery(query).catch(() => null) : null;
    if (q) {
      for (const n of this.vectors!.nearest("doc", q, Math.min(limit * 3, 40))) {
        const [r] = this.sql<Row>`SELECT rowid AS id, path, substr(content, 1, 260) AS snippet, 0 AS score FROM doc_chunks
          WHERE rowid = ${n.id} AND path LIKE ${prefix} ESCAPE '\\'`;
        if (r) byMeaning.push({ ...r, score: n.score });
      }
    }
    const rowOf = new Map<number, Row>([...byMeaning, ...byWords].map((r) => [Number(r.id), r]));
    const words = new Set(byWords.map((r) => r.path));
    const meaning = new Set(byMeaning.map((r) => r.path));
    // Best chunk per file.
    const seen = new Set<string>();
    const hits: SearchHit[] = [];
    for (const id of fuseRanks([byWords.map((r) => Number(r.id)), byMeaning.map((r) => Number(r.id))])) {
      const r = rowOf.get(id)!;
      if (seen.has(r.path)) continue;
      seen.add(r.path);
      // Chunks start with the file name (so a name search finds them); the path says it already.
      const name = r.path.split("/").pop() ?? "";
      const snippet = r.snippet.startsWith(`${name}\n`) ? r.snippet.slice(name.length + 1) : r.snippet;
      const how = words.has(r.path) && meaning.has(r.path) ? "both" : words.has(r.path) ? "words" : "meaning";
      hits.push({ path: r.path, snippet, score: Number(r.score), how });
      if (hits.length >= limit) break;
    }
    return hits;
  }

  stats() {
    const [files] = this.sql<{ n: number }>`SELECT count(*) AS n FROM doc_files WHERE status = 'ok'`;
    const [skipped] = this.sql<{ n: number }>`SELECT count(*) AS n FROM doc_files WHERE status != 'ok'`;
    const problems = this.sql<{ path: string; status: string }>`
      SELECT path, status FROM doc_files WHERE status != 'ok' AND status != 'skipped: type' ORDER BY indexed_at DESC LIMIT 10`;
    return { indexed: Number(files?.n ?? 0), skipped: Number(skipped?.n ?? 0), problems };
  }

  /** retryFailed: also re-try unchanged files whose last attempt failed (the Reindex button). */
  async #refresh(retryFailed = false) {
    const files = await this.#walk(WORKSPACE_ROOT);
    const known = new Map(this.sql<{ path: string; size: number; mtime: number; status: string }>`SELECT path, size, mtime, status FROM doc_files`.map((r) => [r.path, r]));
    let indexed = 0;
    let removed = 0;
    for (const f of files) {
      const k = known.get(f.path);
      known.delete(f.path);
      if (k && k.size === f.size && k.mtime === f.mtime && !(retryFailed && k.status.startsWith("error"))) continue;
      const status = await this.#indexFile(f.path, f.size).catch((err) => `error: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
      this.sql`INSERT INTO doc_files (path, size, mtime, status, indexed_at) VALUES (${f.path}, ${f.size}, ${f.mtime}, ${status}, ${Date.now()})
               ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime, status = excluded.status, indexed_at = excluded.indexed_at`;
      if (status === "ok") indexed++;
    }
    for (const path of known.keys()) {
      this.#forget(path);
      removed++;
    }
    return { indexed, removed, files: files.length };
  }

  async #indexFile(path: string, size: number): Promise<string> {
    this.#dropChunks(path);
    let text: string;
    if (TEXT_EXT.test(path)) {
      if (size > MAX_TEXT_BYTES) return "skipped: too large";
      text = await this.files.readText(path);
    } else if (CONVERT_EXT.test(path)) {
      if (size > MAX_CONVERT_BYTES) return "skipped: too large";
      const converted = await convertToText(this.ai, path, await this.files.read(path));
      if ("error" in converted) return `error: ${converted.error}`.slice(0, 200);
      text = converted.text;
    } else {
      return "skipped: type";
    }
    const name = path.split("/").pop() ?? "";
    chunk(text).forEach((c, i) => {
      // The file name goes into every chunk so a search for it finds the file.
      this.sql`INSERT INTO doc_chunks (path, chunk, content) VALUES (${path}, ${i}, ${`${name}\n${c}`})`;
    });
    return "ok";
  }

  async #walk(dir: string, out: { path: string; size: number; mtime: number }[] = []) {
    if (out.length >= MAX_FILES) return out;
    let entries;
    try {
      entries = await this.files.readdir(dir);
    } catch {
      return out;
    }
    for (const e of entries) {
      const path = `${dir}/${e.name}`;
      if (e.isDirectory) {
        if (!SKIP_DIRS.has(e.name)) await this.#walk(path, out);
      } else if (e.isFile) {
        out.push({ path, size: e.size, mtime: e.mtime });
      }
      if (out.length >= MAX_FILES) break;
    }
    return out;
  }
}

/** Whether Workers AI can turn this file into text (PDFs, Office and similar documents). */
export const isConvertible = (path: string) => CONVERT_EXT.test(path);

/** What a scan or a PDF of images says when asked for its text. */
export const SCANNED_PDF = "is a scan or images only (no text layer), so there is no text to read";

/**
 * A document's text. PDFs: their text layer by pdf.js first (every word, reading order), and
 * Workers AI if that fails or finds no text. Office files: Workers AI, as Markdown. Images
 * (given their type): a description, by Workers AI.
 */
export async function convertToText(
  ai: Ai | undefined,
  path: string,
  bytes: Uint8Array,
  mediaType?: string,
): Promise<{ text: string } | { error: string; scanned?: true }> {
  const name = path.split("/").pop() ?? "file";
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  let scanned = false;
  if (ext === "pdf" || mediaType === "application/pdf") {
    try {
      const pdf = await pdfText(bytes);
      if (!pdf.scanned) return { text: pdf.text };
      scanned = true;
    } catch (err) {
      console.warn("[docs] pdf text layer failed, trying Workers AI", JSON.stringify({ path, error: String(err).slice(0, 300) }));
    }
  }
  if (!ai) return scanned ? { error: SCANNED_PDF, scanned: true } : { error: "this instance has no Workers AI" };
  const type = mediaType ?? CONVERT_MIME[ext];
  let res;
  try {
    res = await ai.toMarkdown({ name, blob: new Blob([bytes], { type }) });
  } catch (err) {
    if (scanned) return { error: SCANNED_PDF, scanned: true };
    throw err;
  }
  if (res.format === "error") return scanned ? { error: SCANNED_PDF, scanned: true } : { error: String(res.error) };
  // Drop the PDF metadata block (IsLinearized=false and so on): noise in search snippets.
  const text = stripConvertMetadata(res.data);
  if (scanned && text.replace(/\s+/g, "").length < 50) return { error: SCANNED_PDF, scanned: true };
  return { text };
}

export function stripConvertMetadata(md: string): string {
  return md.replace(/^## Metadata\n[\s\S]*?(?=^## )/m, "");
}

export function chunk(text: string): string[] {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + CHUNK_CHARS, clean.length);
    if (end < clean.length) {
      // Prefer to break at a paragraph or line end.
      const para = clean.lastIndexOf("\n\n", end);
      const line = clean.lastIndexOf("\n", end);
      const cut = para > start + CHUNK_CHARS / 2 ? para : line > start + CHUNK_CHARS / 2 ? line : end;
      end = cut;
    }
    chunks.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    start = Math.max(end - CHUNK_OVERLAP, start + 1);
  }
  return chunks.filter(Boolean);
}

/** Turn free text into a safe FTS5 query: quoted terms OR-ed, prefix match on the last word. */
export function toFtsQuery(q: string): string {
  const terms = q
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1)
    .slice(0, 12);
  if (!terms.length) return "";
  return terms.map((t, i) => (i === terms.length - 1 ? `"${t}"*` : `"${t}"`)).join(" OR ");
}
