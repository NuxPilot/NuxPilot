import { CHAT_IMAGE_TYPES as IMAGE_TYPES, MAX_CHAT_IMAGE_BYTES } from "@nuxpilot/shared";
import type { Workspace } from "@cloudflare/computer";
import type { ModelMessage } from "ai";

/**
 * The shared workspace, with bulky files kept in R2.
 *
 * Text stays in the workspace (the hub's own SQLite), where the assistant's file tools, grep and
 * the document index read it directly. Images, PDFs, Office documents, archives, media, and any
 * other non-text file of 1 MB or more go to R2. In their place the workspace keeps a small
 * pointer file at the same path, so they still show in listings and to the assistant; the pointer
 * says what the file is and how to get at it.
 *
 * Everything that reads or writes files for people (the Files page, downloads, exports, backups,
 * email attachments, the document index) goes through StoredFiles, which follows pointers. The
 * assistant's own tools see the workspace as it is: a file it writes itself lands there first,
 * and the daily sweep moves it to R2 if it is bulky.
 *
 * Keys: u/<userId>/f/<uuid> for workspace files; u/<userId>/c/<chatId>/<uuid> for chat images.
 * Pointers name the key, so a pointer the assistant copies or moves still works. An object no
 * pointer names is removed by the sweep (after a grace period, so an upload in flight is safe).
 */

type WorkspaceFs = Pick<Workspace["fs"], "readFile" | "writeFile" | "mkdir" | "rm" | "stat" | "readdir">;
export type FilesWorkspace = { fs: WorkspaceFs };

/** What a pointer file says. */
export interface Pointer {
  key: string;
  size: number;
  type: string;
}

export interface Entry {
  name: string;
  size: number;
  mtime: number;
  isFile: boolean;
  isDirectory: boolean;
  /** Set when the bytes are in R2. */
  pointer?: Pointer;
}

const MAGIC = "#nuxpilot-r2 ";
/** Pointer files are well under this; anything larger is never read to check. */
const MAX_POINTER_BYTES = 1024;
/** Non-text files this large go to R2 even when their extension is unknown. */
export const OFFLOAD_BYTES = 1024 * 1024;
/** Objects younger than this are never swept: their pointer may not be written yet. */
const SWEEP_GRACE_MS = 10 * 60 * 1000;

/** Files the assistant reads as text: always kept in the workspace. */
export const TEXT_EXT =
  /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|vue|svelte|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|ps1|bat|sql|log|ini|cfg|conf|env\.example|svg|bib|tex|rst|org)$/i;

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  ico: "image/x-icon",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroenabled.12",
  xlsb: "application/vnd.ms-excel.sheet.binary.macroenabled.12",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  numbers: "application/vnd.apple.numbers",
  pages: "application/vnd.apple.pages",
  key: "application/vnd.apple.keynote",
  epub: "application/epub+zip",
  rtf: "application/rtf",
  zip: "application/zip",
  gz: "application/gzip",
  tgz: "application/gzip",
  tar: "application/x-tar",
  "7z": "application/x-7z-compressed",
  rar: "application/vnd.rar",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  flac: "audio/flac",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  sqlite: "application/vnd.sqlite3",
  db: "application/vnd.sqlite3",
  bin: "application/octet-stream",
  exe: "application/octet-stream",
  dmg: "application/octet-stream",
  iso: "application/octet-stream",
  wasm: "application/wasm",
};

const extOf = (path: string) => (/\.([^./]+)$/.exec(path)?.[1] ?? "").toLowerCase();

export const isText = (path: string) => TEXT_EXT.test(path);

/** The MIME type for a path, by extension (octet-stream when unknown). */
export function mimeOf(path: string): string {
  return MIME[extOf(path)] ?? "application/octet-stream";
}

/** Whether a file of this name and size belongs in R2. */
export function belongsInR2(path: string, size: number): boolean {
  if (isText(path)) return false;
  return extOf(path) in MIME || size >= OFFLOAD_BYTES;
}

const human = (n: number) =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`;

/** A pointer file's text: one machine-readable line, then a note for whoever opens it. */
export function pointerText(p: Pointer, name: string): string {
  return (
    `${MAGIC}${JSON.stringify(p)}\n` +
    `This is a placeholder: "${name}" (${p.type}, ${human(p.size)}) is kept in file storage, not in the workspace. ` +
    `Use open_file with this path to read it (PDFs and Office documents as text; images as the picture and a description); ` +
    `search_files finds text inside PDFs and Office documents. ` +
    `Don't edit this placeholder: overwriting it replaces the file.\n`
  );
}

export function parsePointer(text: string): Pointer | null {
  if (!text.startsWith(MAGIC)) return null;
  try {
    const p = JSON.parse(text.slice(MAGIC.length, text.indexOf("\n") >>> 0)) as Partial<Pointer>;
    if (typeof p.key !== "string" || !p.key || typeof p.size !== "number") return null;
    return { key: p.key, size: p.size, type: typeof p.type === "string" ? p.type : "application/octet-stream" };
  } catch {
    return null;
  }
}

/** The full R2 key for one user's relative key. */
export const objectKeyFor = (userId: string, rel: string) => `u/${userId}/${rel}`;

/** Bytes as base64, in chunks (spreading a large array into fromCharCode overflows the stack). */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
}

const bytesOf = async (stream: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(stream).arrayBuffer());

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

export class StoredFiles {
  /** Pointer checks by path, valid while the workspace file's mtime and size are unchanged. */
  readonly #pointers = new Map<string, { mtime: number; size: number; pointer: Pointer | null }>();

  constructor(
    private readonly workspace: FilesWorkspace,
    /** Undefined on an instance without the FILES bucket: then everything stays in the workspace. */
    private readonly bucket: R2Bucket | undefined,
    private readonly userId: string,
  ) {}

  get hasBucket() {
    return Boolean(this.bucket);
  }

  /** The full R2 key for a key relative to this user (`f/...`, `c/...`). */
  objectKey(rel: string) {
    return objectKeyFor(this.userId, rel);
  }

  /** The pointer at a path, if the file there is one. */
  async pointerAt(path: string, stat?: { size: number; mtime: number }): Promise<Pointer | null> {
    if (isText(path)) return null;
    const s = stat ?? (await this.workspace.fs.stat(path).catch(() => null));
    if (!s || s.size > MAX_POINTER_BYTES) return null;
    const cached = this.#pointers.get(path);
    if (cached && cached.mtime === s.mtime && cached.size === s.size) return cached.pointer;
    const text = await this.workspace.fs.readFile(path, "utf8").catch(() => "");
    const pointer = parsePointer(text);
    this.#pointers.set(path, { mtime: s.mtime, size: s.size, pointer });
    return pointer;
  }

  /** stat, with the real size for a file in R2. Null when nothing is there. */
  async stat(path: string): Promise<{ size: number; mtime: number; isFile: boolean; isDirectory: boolean; pointer?: Pointer } | null> {
    const s = await this.workspace.fs.stat(path).catch(() => null);
    if (!s) return null;
    const base = { size: s.size, mtime: s.mtime, isFile: s.isFile, isDirectory: s.isDirectory };
    if (!s.isFile) return base;
    const pointer = await this.pointerAt(path, s);
    return pointer ? { ...base, size: pointer.size, pointer } : base;
  }

  /** A directory's entries, with real sizes for files in R2. Throws when it isn't a directory. */
  async readdir(dir: string): Promise<Entry[]> {
    const entries = await this.workspace.fs.readdir(dir);
    return Promise.all(
      entries.map(async (e) => {
        const entry: Entry = { name: e.name, size: e.size, mtime: e.mtime, isFile: e.isFile, isDirectory: e.isDirectory };
        if (!e.isFile) return entry;
        const pointer = await this.pointerAt(`${dir === "/" ? "" : dir}/${e.name}`, e);
        return pointer ? { ...entry, size: pointer.size, pointer } : entry;
      }),
    );
  }

  /** A file's bytes as a stream, wherever they are. Null when nothing is there (or R2 lost it). */
  async open(path: string): Promise<{ body: ReadableStream<Uint8Array>; size: number; type: string } | null> {
    const s = await this.stat(path);
    if (!s?.isFile) return null;
    if (!s.pointer) return { body: await this.workspace.fs.readFile(path), size: s.size, type: mimeOf(path) };
    const obj = await this.bucket?.get(s.pointer.key);
    if (!obj) return null;
    return { body: obj.body, size: obj.size, type: s.pointer.type };
  }

  /** A file's bytes. Throws when it is missing. */
  async read(path: string): Promise<Uint8Array> {
    const f = await this.open(path);
    if (!f) throw new Error(`No such file: ${path}`);
    return bytesOf(f.body);
  }

  async readText(path: string): Promise<string> {
    return new TextDecoder().decode(await this.read(path));
  }

  /** Write a file, to R2 when it belongs there. Creates its folder. */
  async mkdir(path: string): Promise<void> {
    await this.workspace.fs.mkdir(path, { recursive: true });
  }

  async write(path: string, content: Uint8Array | string): Promise<{ size: number; inR2: boolean }> {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    await this.workspace.fs.mkdir(parentOf(path), { recursive: true });
    if (!this.bucket || !belongsInR2(path, bytes.byteLength)) {
      await this.workspace.fs.writeFile(path, bytes);
      return { size: bytes.byteLength, inR2: false };
    }
    const type = mimeOf(path);
    const key = this.objectKey(`f/${crypto.randomUUID()}`);
    // The object first, then its pointer: a crash in between leaves an orphan the sweep removes,
    // never a pointer to nothing.
    await this.bucket.put(key, bytes, { httpMetadata: { contentType: type }, customMetadata: { path } });
    await this.workspace.fs.writeFile(path, pointerText({ key, size: bytes.byteLength, type }, path.split("/").pop() ?? "file"));
    return { size: bytes.byteLength, inR2: true };
  }

  /**
   * Delete a file or folder. Its R2 objects go at the next sweep, since a copy of a pointer may
   * still name them; returns whether there were any, so the caller can sweep soon.
   */
  async remove(path: string): Promise<{ hadObjects: boolean }> {
    let hadObjects = false;
    if (this.bucket) {
      const s = await this.stat(path);
      if (s?.pointer) hadObjects = true;
      else if (s?.isDirectory) hadObjects = (await this.#walk(path, true).catch(() => ({ pointers: [1] }))).pointers.length > 0;
    }
    await this.workspace.fs.rm(path, { recursive: true, force: true });
    return { hadObjects };
  }

  /**
   * Move bulky files the assistant wrote into R2, and delete R2 objects nothing names any more.
   * `referencedChatKeys` returns the chat-image keys each chat's messages still use (null for a
   * chat that no longer exists), so images from cleared or deleted chats go too.
   */
  async sweep(referencedChatKeys: (chatId: string) => Promise<Set<string> | null>, now = Date.now()): Promise<{ moved: number; removed: number }> {
    if (!this.bucket) return { moved: 0, removed: 0 };
    const { pointers, bulky } = await this.#walk("/workspace", false);
    let moved = 0;
    for (const f of bulky) {
      try {
        if (await this.#moveToR2(f)) moved++;
      } catch (err) {
        console.error("[files] move to R2 failed", JSON.stringify({ path: f.path, error: String(err) }));
      }
    }
    const named = new Set(pointers.map((p) => p.key));
    const chatKeys = new Map<string, Set<string> | null>();
    let removed = 0;
    const prefix = this.objectKey("");
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix, cursor, limit: 1000 });
      const doomed: string[] = [];
      for (const o of page.objects) {
        if (now - o.uploaded.getTime() < SWEEP_GRACE_MS) continue;
        const rel = o.key.slice(prefix.length);
        if (rel.startsWith("f/")) {
          if (!named.has(o.key)) doomed.push(o.key);
        } else if (rel.startsWith("c/")) {
          const chatId = rel.split("/")[1] ?? "";
          if (!chatKeys.has(chatId)) chatKeys.set(chatId, await referencedChatKeys(chatId));
          if (!chatKeys.get(chatId)?.has(rel)) doomed.push(o.key);
        }
      }
      if (doomed.length) {
        await this.bucket.delete(doomed);
        removed += doomed.length;
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return { moved, removed };
  }

  /** Copy a workspace file to R2 and leave a pointer, unless it changed meanwhile. */
  async #moveToR2(f: { path: string; size: number; mtime: number }): Promise<boolean> {
    const bytes = await bytesOf(await this.workspace.fs.readFile(f.path));
    const type = mimeOf(f.path);
    const key = this.objectKey(`f/${crypto.randomUUID()}`);
    await this.bucket!.put(key, bytes, { httpMetadata: { contentType: type }, customMetadata: { path: f.path } });
    const now = await this.workspace.fs.stat(f.path).catch(() => null);
    if (!now || now.mtime !== f.mtime || now.size !== f.size) {
      await this.bucket!.delete(key);
      return false;
    }
    await this.workspace.fs.writeFile(f.path, pointerText({ key, size: bytes.byteLength, type }, f.path.split("/").pop() ?? "file"));
    return true;
  }

  /**
   * Every pointer under a folder, and the bulky files not yet in R2. Throws if a folder can't be
   * read, so a sweep never deletes objects on the strength of a partial listing.
   */
  async #walk(dir: string, pointersOnly: boolean, out = { pointers: [] as Pointer[], bulky: [] as { path: string; size: number; mtime: number }[] }) {
    const exists = await this.workspace.fs.stat(dir).catch(() => null);
    if (!exists) return out;
    for (const e of await this.workspace.fs.readdir(dir)) {
      const path = `${dir === "/" ? "" : dir}/${e.name}`;
      if (e.isDirectory) await this.#walk(path, pointersOnly, out);
      else if (e.isFile) {
        const pointer = await this.pointerAt(path, e);
        if (pointer) out.pointers.push(pointer);
        else if (!pointersOnly && belongsInR2(path, e.size)) out.bulky.push({ path, size: e.size, mtime: e.mtime });
      }
    }
    return out;
  }
}

// ---- Chat images ---------------------------------------------------------------------------

/**
 * A chat image's URL as stored in the message: `r2:c/<chatId>/<id>`. It names no user, so a
 * restored backup keeps working under another account; the web app turns it into a link to the
 * signed-in owner's hub, and the chat loads the bytes for the model before each turn.
 */
export const CHAT_IMAGE_SCHEME = "r2:";
export const CHAT_IMAGE_TYPES: ReadonlySet<string> = new Set(IMAGE_TYPES);
export { MAX_CHAT_IMAGE_BYTES };

/** The relative key in an `r2:` URL, if it is a well-formed chat image key. */
export function chatImageKey(url: unknown): string | null {
  const s = url instanceof URL ? url.href : typeof url === "string" ? url : "";
  if (!s.startsWith(CHAT_IMAGE_SCHEME)) return null;
  const rel = s.slice(CHAT_IMAGE_SCHEME.length);
  return /^c\/[a-z0-9-]{1,64}\/[a-z0-9-]{1,64}$/i.test(rel) ? rel : null;
}

/** Every chat-image key a list of UI messages uses. */
export function chatImageKeys(messages: readonly { parts?: readonly unknown[] }[]): Set<string> {
  const keys = new Set<string>();
  for (const m of messages) {
    for (const p of m.parts ?? []) {
      const key = chatImageKey((p as { url?: unknown }).url);
      if (key) keys.add(key);
    }
  }
  return keys;
}

/** A file part's link: a bare string or URL, or AI SDK 7's tagged `{ type: "url", url }`. */
function linkOf(data: unknown): unknown {
  if (data && typeof data === "object" && !(data instanceof URL) && (data as { type?: unknown }).type === "url") return (data as { url?: unknown }).url;
  return data;
}

/**
 * The model can't fetch `r2:` links: swap each chat image for its bytes before a turn. Returns
 * null when no message has one. An image that is gone becomes a short note instead.
 */
export async function withChatImages(
  messages: ModelMessage[],
  load: (key: string) => Promise<{ bytes: Uint8Array; type: string } | null>,
  /** When set (an image model is saved), the picture is replaced by its description. */
  describe?: (key: string, img: { bytes: Uint8Array; type: string }) => Promise<string | null>,
): Promise<ModelMessage[] | null> {
  let changed = false;
  const out = await Promise.all(
    messages.map(async (m) => {
      if (m.role !== "user" || typeof m.content === "string") return m;
      const content = await Promise.all(
        m.content.map(async (part) => {
          const key = chatImageKey(linkOf(part.type === "image" ? part.image : part.type === "file" ? part.data : undefined));
          if (!key) return part;
          changed = true;
          const img = await load(key).catch(() => null);
          if (!img) return { type: "text" as const, text: "[An image that is no longer stored]" };
          if (describe) {
            const text = await describe(key, img).catch(() => null);
            return { type: "text" as const, text: text ? `[Image, described by the image model: ${text}]` : "[An image the image model could not describe]" };
          }
          return part.type === "image"
            ? { ...part, image: img.bytes, mediaType: img.type }
            : { ...part, data: { type: "data" as const, data: img.bytes }, mediaType: img.type };
        }),
      );
      return { ...m, content } as ModelMessage;
    }),
  );
  return changed ? out : null;
}
