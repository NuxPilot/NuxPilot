import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";

/**
 * The export bundle: one zip with everything that makes the assistant "yours", and nothing
 * secret. Machine-readable JSON for import, plus readable copies (SKILL.md files, Markdown
 * transcripts) so the archive is useful on its own.
 *
 *   manifest.json            format, version, when, counts
 *   README.md                what is in it and what is not
 *   data/*.json              settings, memory, rules, tasks, skills (all versions), MCP list, channels
 *   chats/<id>.json          chat metadata and its messages (Think UIMessages)
 *   chats/<id>.md            readable transcript
 *   skills/<name>/...        the current version of each skill as Agent Skills files
 *   files/workspace/...      the shared workspace, byte for byte (files kept in R2 included)
 *   chat-images/c/<chat>/<id> images attached in chats; data/chat-images.json has their types
 *
 * Never included: API keys and tool secrets, channel tokens, MCP credentials, usage history.
 */

export const BUNDLE_FORMAT = "nuxpilot-export";
export const BUNDLE_VERSION = 1;
/** A personal export should be far smaller; past this the hub refuses rather than run out of memory. */
export const MAX_BUNDLE_BYTES = 80 * 1024 * 1024;

export interface ChatExport {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Archived chats stay archived after an import. */
  archivedAt?: number;
  projectId?: string;
  messages: unknown[];
}

export interface ProjectExport {
  id: string;
  name: string;
  /** Its folder name under /workspace/projects; the folder's files are in files/. */
  slug: string;
  instructions: string;
  createdAt: number;
}

export interface Bundle {
  manifest: {
    format: typeof BUNDLE_FORMAT;
    version: number;
    exportedAt: string;
    counts: Record<string, number>;
  };
  settings: Record<string, string>;
  memoryBlocks: { label: string; content: string }[];
  rules: { text: string; active: boolean; provenance: unknown; createdAt: number }[];
  tasks: Record<string, unknown>[];
  skills: { skills: Record<string, unknown>[]; versions: Record<string, unknown>[] };
  mcpServers: { name: string; url: string; policy: string }[];
  channels: { platform: string; display: string | null }[];
  chats: ChatExport[];
  /** Missing from exports made before projects existed. */
  projects?: ProjectExport[];
  files: { path: string; bytes: Uint8Array }[];
  /** Images attached in chats, by the key their messages name (`r2:<key>`). Missing from older exports. */
  chatImages?: { key: string; type: string; bytes: Uint8Array }[];
}

const json = (v: unknown) => strToU8(JSON.stringify(v, null, 2));

const README = `# Assistant export

Everything your assistant knows and has made, as of the date in manifest.json:
memory and custom instructions, learned rules, scheduled tasks, skills (every version),
projects, chats (with the images attached in them), and the shared workspace files.

Import it from Settings → Backup on any instance (yours, or a new one). Import merges:
it never deletes anything, and keeps what is already there when both have something.

Not included, on purpose: API keys and tool secrets, channel bot tokens, connector (MCP)
logins and usage history. After importing, add your keys again, reconnect the channels and
connectors listed in data/channels.json and data/mcp-servers.json.
`;

/** Plain text of a UIMessage's text parts, for the readable transcripts. */
function messageText(m: unknown): string {
  const parts = ((m as { parts?: { type: string; text?: string }[] }).parts ?? []) as { type: string; text?: string }[];
  return parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join("").trim();
}

export function transcript(chat: ChatExport): string {
  const lines = [`# ${chat.title}`, "", `Started ${new Date(chat.createdAt).toISOString()}`, ""];
  for (const m of chat.messages) {
    const role = (m as { role?: string }).role;
    const text = messageText(m);
    if (!text || (role !== "user" && role !== "assistant")) continue;
    lines.push(`## ${role === "user" ? "You" : "Assistant"}`, "", text, "");
  }
  return lines.join("\n");
}

/** A path inside the zip for a workspace file ("/workspace/a/b.txt" → "files/workspace/a/b.txt"). */
const filePath = (p: string) => `files/${p.replace(/^\/+/, "")}`;

export function buildZip(b: Bundle): Uint8Array {
  const z: Zippable = {
    "manifest.json": json(b.manifest),
    "README.md": strToU8(README),
    "data/settings.json": json(b.settings),
    "data/memory.json": json(b.memoryBlocks),
    "data/rules.json": json(b.rules),
    "data/tasks.json": json(b.tasks),
    "data/skills.json": json(b.skills),
    "data/mcp-servers.json": json(b.mcpServers),
    "data/channels.json": json(b.channels),
    "data/projects.json": json(b.projects ?? []),
  };
  for (const c of b.chats) {
    z[`chats/${c.id}.json`] = json(c);
    z[`chats/${c.id}.md`] = strToU8(transcript(c));
  }
  // Readable copies of each skill's current version.
  const current = new Map(b.skills.skills.map((s) => [String(s.name), s.current_version]));
  for (const v of b.skills.versions) {
    if (current.get(String(v.name)) !== v.version) continue;
    const draft = JSON.parse(String(v.draft_json)) as { name: string; skillMd?: string; scripts: { path: string; content: string }[]; references: { path: string; content: string }[] };
    if (typeof v.skill_md === "string") z[`skills/${draft.name}/SKILL.md`] = strToU8(v.skill_md);
    for (const f of [...draft.scripts, ...draft.references]) z[`skills/${draft.name}/${f.path}`] = strToU8(f.content);
  }
  for (const f of b.files) z[filePath(f.path)] = [f.bytes, { level: 0 }];
  const images = b.chatImages ?? [];
  if (images.length) z["data/chat-images.json"] = json(images.map((i) => ({ key: i.key, type: i.type })));
  for (const i of images) z[`chat-images/${i.key}`] = [i.bytes, { level: 0 }];
  return zipSync(z, { level: 6 });
}

const read = <T>(files: Record<string, Uint8Array>, path: string, fallback: T): T => {
  const bytes = files[path];
  return bytes ? (JSON.parse(strFromU8(bytes)) as T) : fallback;
};

/** Read and check a bundle. Throws a message the owner can act on. */
export function readZip(bytes: Uint8Array): Bundle {
  if (bytes.byteLength > MAX_BUNDLE_BYTES) throw new Error("That file is too large to import (over 80 MB).");
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new Error("That is not a zip file.");
  }
  const manifest = read<Bundle["manifest"] | null>(files, "manifest.json", null);
  if (!manifest || manifest.format !== BUNDLE_FORMAT) throw new Error("That zip is not an assistant export (no manifest).");
  if (manifest.version > BUNDLE_VERSION) throw new Error(`That export is from a newer version (format ${manifest.version}). Update first.`);
  const chats = Object.keys(files)
    .filter((p) => /^chats\/[^/]+\.json$/.test(p))
    .map((p) => read<ChatExport>(files, p, null as never));
  const workspace = Object.keys(files)
    .filter((p) => p.startsWith("files/workspace/") && !p.endsWith("/"))
    .map((p) => ({ path: `/${p.slice("files/".length)}`, bytes: files[p]! }));
  return {
    manifest,
    settings: read(files, "data/settings.json", {}),
    memoryBlocks: read(files, "data/memory.json", []),
    rules: read(files, "data/rules.json", []),
    tasks: read(files, "data/tasks.json", []),
    skills: read(files, "data/skills.json", { skills: [], versions: [] }),
    mcpServers: read(files, "data/mcp-servers.json", []),
    channels: read(files, "data/channels.json", []),
    chats,
    projects: read(files, "data/projects.json", []),
    files: workspace,
    chatImages: read<{ key: string; type: string }[]>(files, "data/chat-images.json", [])
      .filter((i) => typeof i.key === "string" && files[`chat-images/${i.key}`])
      .map((i) => ({ key: i.key, type: String(i.type), bytes: files[`chat-images/${i.key}`]! })),
  };
}

/** The export's file name: "assistant-export-2026-12-23.zip". */
export const exportFileName = (date: Date) => `assistant-export-${date.toISOString().slice(0, 10)}.zip`;
