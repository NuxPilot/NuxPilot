import { toFtsQuery } from "./doc-index";
import { ensureVectorTable, fuseRanks, type VectorIndex } from "./vectors";

/**
 * Full-text index of the owner's past conversations, kept in the hub's SQLite (FTS5, BM25), so
 * the assistant can look up what was said in other chats (`search_chats`) and the web app can
 * search messages.
 *
 * Each chat keeps its own messages; the hub only copies their text here. Syncing is lazy: a
 * search first re-reads chats whose `updated_at` moved since they were last copied (every turn
 * moves it), so nothing has to be pushed on each message. Message times are approximate: the
 * chat's last activity when the message was first copied (Think stores no time per message we
 * can rely on).
 */

type Sql = <T = Record<string, string | number | boolean | null>>(strings: TemplateStringsArray, ...values: unknown[]) => T[];

export interface ChatText {
  id: string;
  role: "user" | "assistant";
  text: string;
}

export interface ChatHit {
  chatId: string;
  title: string;
  archived: boolean;
  /** Approximate time of the message (ms). */
  at: number;
  role: "user" | "assistant";
  messageId: string;
  snippet: string;
  /** Found by its words, by its meaning (similar words, other phrasing), or both. */
  how: "words" | "meaning" | "both";
}

/** Longest stretch of one message that is indexed. Longer replies are cut, not skipped. */
export const MAX_INDEXED_CHARS = 20_000;
/** At most this many chats are re-read per search, most recently active first. */
const SYNC_BATCH = 40;
/** Hits shown per chat, so one long chat doesn't fill the results. */
const PER_CHAT = 2;
/** For the chat that asks: its short messages repeat the question, and rank above a long one with the answer. */
const OWN_CHAT = 6;

export class ChatIndex {
  #syncing?: Promise<number>;

  constructor(
    private readonly sql: Sql,
    /** The chat's current messages, text only. Null when the chat is gone. */
    private readonly load: (chatId: string) => Promise<ChatText[] | null>,
    /** Search by meaning as well as words, when this instance can embed text. */
    private readonly vectors?: VectorIndex,
  ) {}

  init() {
    this.sql`CREATE VIRTUAL TABLE IF NOT EXISTS chat_text USING fts5(chat_id UNINDEXED, msg_id UNINDEXED, role UNINDEXED, at UNINDEXED, content, tokenize = 'porter unicode61')`;
    this.sql`CREATE TABLE IF NOT EXISTS chat_text_state (chat_id TEXT PRIMARY KEY, synced_at INTEGER NOT NULL)`;
    ensureVectorTable(this.sql);
  }

  /** Forget a chat (deleted), or mark it to be read again in full (its history was replaced). */
  forget(chatId: string) {
    // Vectors first, while their rows still say which they are (vectors.ts).
    this.sql`DELETE FROM vec WHERE kind = 'chat' AND id IN (SELECT rowid FROM chat_text WHERE chat_id = ${chatId})`;
    this.sql`DELETE FROM chat_text WHERE chat_id = ${chatId}`;
    this.sql`DELETE FROM chat_text_state WHERE chat_id = ${chatId}`;
  }

  /** Copy chats that changed since their last copy. Returns how many were read. */
  sync(): Promise<number> {
    this.#syncing ??= this.#sync().finally(() => (this.#syncing = undefined));
    return this.#syncing;
  }

  async #sync(): Promise<number> {
    const stale = this.sql<{ id: string; updated_at: number }>`
      SELECT m.id, m.updated_at FROM chat_meta m LEFT JOIN chat_text_state s ON s.chat_id = m.id
      WHERE s.synced_at IS NULL OR m.updated_at > s.synced_at
      ORDER BY m.updated_at DESC LIMIT ${SYNC_BATCH}`;
    for (const chat of stale) {
      const messages = await this.load(chat.id).catch((err) => {
        console.warn("[chat-index] could not read chat", chat.id, String(err));
        return undefined;
      });
      if (messages === undefined) continue; // try again next time
      if (messages === null) {
        this.forget(chat.id);
        continue;
      }
      this.#store(chat.id, messages, chat.updated_at);
    }
    // Rows of chats that no longer exist (deleted while this hub was older than the index).
    this.sql`DELETE FROM vec WHERE kind = 'chat' AND id IN (SELECT rowid FROM chat_text WHERE chat_id NOT IN (SELECT id FROM chat_meta))`;
    this.sql`DELETE FROM chat_text WHERE chat_id NOT IN (SELECT id FROM chat_meta)`;
    this.sql`DELETE FROM chat_text_state WHERE chat_id NOT IN (SELECT id FROM chat_meta)`;
    return stale.length;
  }

  /** Make the index match the chat's messages: add new ones, drop removed or edited ones. */
  #store(chatId: string, messages: ChatText[], at: number) {
    const have = new Map(
      this.sql<{ msg_id: string; content: string }>`SELECT msg_id, content FROM chat_text WHERE chat_id = ${chatId}`.map((r) => [r.msg_id, r.content]),
    );
    const keep = new Set<string>();
    for (const m of messages) {
      const text = m.text.trim().slice(0, MAX_INDEXED_CHARS);
      if (!text) continue;
      keep.add(m.id);
      const old = have.get(m.id);
      if (old === text) continue;
      if (old !== undefined) this.#drop(chatId, m.id);
      this.sql`INSERT INTO chat_text (chat_id, msg_id, role, at, content) VALUES (${chatId}, ${m.id}, ${m.role}, ${at}, ${text})`;
    }
    for (const id of have.keys()) if (!keep.has(id)) this.#drop(chatId, id);
    this.sql`INSERT INTO chat_text_state (chat_id, synced_at) VALUES (${chatId}, ${at})
             ON CONFLICT(chat_id) DO UPDATE SET synced_at = excluded.synced_at`;
  }

  #drop(chatId: string, msgId: string) {
    this.sql`DELETE FROM vec WHERE kind = 'chat' AND id IN (SELECT rowid FROM chat_text WHERE chat_id = ${chatId} AND msg_id = ${msgId})`;
    this.sql`DELETE FROM chat_text WHERE chat_id = ${chatId} AND msg_id = ${msgId}`;
  }

  /** Matches by words (full text) and by meaning (vectors), merged into one ranking. */
  async search(query: string, limit = 8, opts: { skipChat?: string; ownChat?: string } = {}): Promise<ChatHit[]> {
    await this.sync();
    const skip = opts.skipChat ?? "";
    const match = toFtsQuery(query);
    type Row = { id: number; chat_id: string; msg_id: string; role: string; at: number; snippet: string; title: string | null; archived_at: number | null };
    const byWords = match
      ? this.sql<Row>`
          SELECT t.rowid AS id, t.chat_id, t.msg_id, t.role, t.at, snippet(chat_text, 4, '«', '»', ' … ', 24) AS snippet, m.title, m.archived_at
          FROM chat_text t JOIN chat_meta m ON m.id = t.chat_id
          WHERE chat_text MATCH ${match} AND t.chat_id != ${skip}
          ORDER BY bm25(chat_text) LIMIT ${Math.min(limit * 4, 80)}`
      : [];
    const byMeaning: Row[] = [];
    const q = this.vectors ? await this.vectors.embedQuery(query).catch(() => null) : null;
    if (q) {
      for (const n of this.vectors!.nearest("chat", q, Math.min(limit * 4, 40))) {
        const [r] = this.sql<Row>`
          SELECT t.rowid AS id, t.chat_id, t.msg_id, t.role, t.at, substr(t.content, 1, 220) AS snippet, m.title, m.archived_at
          FROM chat_text t JOIN chat_meta m ON m.id = t.chat_id WHERE t.rowid = ${n.id} AND t.chat_id != ${skip}`;
        if (r) byMeaning.push({ ...r, snippet: r.snippet.length >= 220 ? `${r.snippet} …` : r.snippet });
      }
    }
    const rowOf = new Map<number, Row>([...byMeaning, ...byWords].map((r) => [Number(r.id), r]));
    const wordIds = new Set(byWords.map((r) => Number(r.id)));
    const meaningIds = new Set(byMeaning.map((r) => Number(r.id)));
    const ranked = fuseRanks([byWords.map((r) => Number(r.id)), byMeaning.map((r) => Number(r.id))]);
    const perChat = new Map<string, number>();
    const hits: ChatHit[] = [];
    for (const id of ranked) {
      const r = rowOf.get(id)!;
      const n = perChat.get(r.chat_id) ?? 0;
      if (n >= (r.chat_id === opts.ownChat ? OWN_CHAT : PER_CHAT)) continue;
      perChat.set(r.chat_id, n + 1);
      hits.push({
        chatId: r.chat_id,
        title: r.title ?? "Chat",
        archived: Boolean(r.archived_at),
        at: Number(r.at),
        role: r.role === "user" ? "user" : "assistant",
        messageId: r.msg_id,
        snippet: r.snippet.replace(/\s+/g, " ").trim(),
        how: wordIds.has(id) && meaningIds.has(id) ? "both" : wordIds.has(id) ? "words" : "meaning",
      });
      if (hits.length >= limit) break;
    }
    return hits;
  }

  stats() {
    const [chats] = this.sql<{ n: number }>`SELECT count(*) AS n FROM chat_text_state`;
    const [messages] = this.sql<{ n: number }>`SELECT count(*) AS n FROM chat_text`;
    return { chats: chats?.n ?? 0, messages: messages?.n ?? 0 };
  }
}

/**
 * A stretch of a conversation for `read_chat`: the messages around one (or the last ones),
 * each cut to a readable length, the whole kept under a budget.
 */
export function chatExcerpt(messages: ChatText[], around: string | null, opts: { before?: number; after?: number; maxChars?: number } = {}) {
  const before = opts.before ?? 4;
  const after = opts.after ?? 4;
  const maxChars = opts.maxChars ?? 12_000;
  const at = around ? messages.findIndex((m) => m.id === around) : -1;
  const [from, to] = at >= 0 ? [Math.max(0, at - before), Math.min(messages.length, at + after + 1)] : [Math.max(0, messages.length - before - after), messages.length];
  const each = Math.max(600, Math.floor(maxChars / Math.max(1, to - from)));
  const lines = messages.slice(from, to).map((m) => {
    const text = m.text.trim();
    const cut = text.length > each ? `${text.slice(0, each)} … [cut, ${text.length - each} more characters]` : text;
    return `${m.role === "user" ? "Owner" : "Assistant"}${m.id === around ? " (the match)" : ""}: ${cut}`;
  });
  return { lines, from, to, total: messages.length, found: at >= 0 };
}
