/**
 * Search by meaning, kept in the hub's own SQLite: no Vectorize index to create, nothing more
 * to set up. One owner's chats and files are a few thousand pieces of text, which a plain scan
 * compares in milliseconds.
 *
 * Each row of a full-text index (chat messages in `chat_text`, file chunks in `doc_chunks`) gets
 * a vector, keyed by that row's rowid. Whoever deletes rows from those tables deletes their
 * vectors first (see `dropVectors`), so a reused rowid never inherits an old vector. Vectors are
 * made in the background, a batch at a time (`embedPending`); until then a row is still found
 * by its words.
 *
 * Vectors are normalised and stored as 8-bit integers (1 KB each for bge-m3): plenty for ranking.
 */

type Sql = <T = Record<string, string | number | boolean | null>>(strings: TemplateStringsArray, ...values: unknown[]) => T[];

export type VectorKind = "chat" | "doc";
/** Turns texts into vectors, one per text, all the same length. */
export type Embedder = (texts: string[]) => Promise<number[][]>;

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
/** Text beyond this is cut before embedding (well inside bge-m3's limit, and the gist is early). */
const MAX_EMBED_CHARS = 2_000;
const BATCH = 32;
/** Rows embedded per background run; the run schedules another while rows are left. */
export const PER_RUN = 256;
/** Below this similarity a meaning-only match is noise, not a find. */
export const MIN_SIMILARITY = 0.5;

/** The vector table. Created by every index that drops vectors, so the order of `init` calls doesn't matter. */
export function ensureVectorTable(sql: Sql) {
  sql`CREATE TABLE IF NOT EXISTS vec (kind TEXT NOT NULL, id INTEGER NOT NULL, v BLOB NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID`;
}

/** Rough token count for billing estimates: about 4 characters a token. */
export const estimateTokens = (texts: string[]) => Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4);

/**
 * Workers AI as an Embedder. `onUsage` gets each batch's input tokens: the model is billed per
 * input token but doesn't report them, so they're estimated.
 */
export function workersAiEmbedder(ai: Ai, onUsage?: (inputTokens: number) => void): Embedder {
  return async (texts) => {
    const res = (await ai.run(EMBEDDING_MODEL as never, { text: texts } as never)) as { data?: number[][] };
    if (!Array.isArray(res?.data) || res.data.length !== texts.length) throw new Error("The embedding model returned no vectors");
    onUsage?.(estimateTokens(texts));
    return res.data;
  };
}

/** Unit length, then 8-bit: the dot product of two stored vectors is their cosine similarity × 127². */
export function quantize(v: number[]): Uint8Array {
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  const out = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = Math.max(-127, Math.min(127, Math.round((v[i]! / norm) * 127)));
  return new Uint8Array(out.buffer);
}

function similarity(a: Int8Array, b: Int8Array): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < n; i++) dot += a[i]! * b[i]!;
  return dot / (127 * 127);
}

const asInt8 = (blob: unknown): Int8Array => {
  if (blob instanceof ArrayBuffer) return new Int8Array(blob);
  const u = blob as Uint8Array;
  return new Int8Array(u.buffer, u.byteOffset, u.byteLength);
};

export class VectorIndex {
  constructor(
    private readonly sql: Sql,
    /** Null when this instance has no Workers AI: search by meaning is then simply off. */
    public embedder: Embedder | null,
  ) {}

  init() {
    ensureVectorTable(this.sql);
  }

  get enabled() {
    return Boolean(this.embedder);
  }

  /** Rows of that index with no vector yet. */
  #pending(kind: VectorKind, limit: number): { id: number; content: string }[] {
    // The table name is one of two constants, never input.
    return kind === "chat"
      ? this.sql<{ id: number; content: string }>`SELECT t.rowid AS id, t.content FROM chat_text t
          WHERE NOT EXISTS (SELECT 1 FROM vec v WHERE v.kind = 'chat' AND v.id = t.rowid) LIMIT ${limit}`
      : this.sql<{ id: number; content: string }>`SELECT t.rowid AS id, t.content FROM doc_chunks t
          WHERE NOT EXISTS (SELECT 1 FROM vec v WHERE v.kind = 'doc' AND v.id = t.rowid) LIMIT ${limit}`;
  }

  pendingCount(): number {
    if (!this.enabled) return 0;
    const [c] = this.sql<{ n: number }>`SELECT count(*) AS n FROM chat_text t WHERE NOT EXISTS (SELECT 1 FROM vec v WHERE v.kind = 'chat' AND v.id = t.rowid)`;
    const [d] = this.sql<{ n: number }>`SELECT count(*) AS n FROM doc_chunks t WHERE NOT EXISTS (SELECT 1 FROM vec v WHERE v.kind = 'doc' AND v.id = t.rowid)`;
    return Number(c?.n ?? 0) + Number(d?.n ?? 0);
  }

  /** Embed up to `budget` rows still without a vector. Returns how many are left. */
  async embedPending(budget = PER_RUN): Promise<number> {
    if (!this.embedder) return 0;
    let left = budget;
    for (const kind of ["chat", "doc"] as const) {
      while (left > 0) {
        const rows = this.#pending(kind, Math.min(BATCH, left));
        if (!rows.length) break;
        const vectors = await this.embedder(rows.map((r) => r.content.slice(0, MAX_EMBED_CHARS)));
        rows.forEach((r, i) => {
          this.sql`INSERT OR REPLACE INTO vec (kind, id, v) VALUES (${kind}, ${r.id}, ${quantize(vectors[i]!)})`;
        });
        left -= rows.length;
      }
    }
    return this.pendingCount();
  }

  async embedQuery(text: string): Promise<Int8Array | null> {
    if (!this.embedder || !text.trim()) return null;
    const [v] = await this.embedder([text.slice(0, MAX_EMBED_CHARS)]);
    return v ? new Int8Array(quantize(v).buffer) : null;
  }

  /** The rowids of that index most similar to the query, best first, above MIN_SIMILARITY. */
  nearest(kind: VectorKind, query: Int8Array, limit: number): { id: number; score: number }[] {
    const best: { id: number; score: number }[] = [];
    for (const row of this.sql<{ id: number; v: ArrayBuffer }>`SELECT id, v FROM vec WHERE kind = ${kind}`) {
      const score = similarity(query, asInt8(row.v));
      if (score < MIN_SIMILARITY) continue;
      best.push({ id: Number(row.id), score });
    }
    return best.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  stats() {
    const rows = this.sql<{ kind: string; n: number }>`SELECT kind, count(*) AS n FROM vec GROUP BY kind`;
    const n = (k: string) => Number(rows.find((r) => r.kind === k)?.n ?? 0);
    return { enabled: this.enabled, chats: n("chat"), files: n("doc"), pending: this.pendingCount() };
  }
}

/**
 * Merge ranked lists (words, meaning) by reciprocal rank: an item high in either list ranks
 * high, one found by both ranks higher still. Keys must identify the same item across lists.
 */
export function fuseRanks<K>(lists: K[][], k = 60): K[] {
  const score = new Map<K, number>();
  for (const list of lists) list.forEach((key, i) => score.set(key, (score.get(key) ?? 0) + 1 / (k + i + 1)));
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([key]) => key);
}
