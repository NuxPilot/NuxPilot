import { createDb, schema } from "@nuxpilot/db";
import { eq } from "drizzle-orm";
import { listIdentities } from "../../channels/identity";
import { safePath, WORKSPACE_ROOT } from "../../files";
import { D1BlockProvider } from "../../memory";
import { type Bundle, BUNDLE_FORMAT, BUNDLE_VERSION, type ChatExport, exportFileName, type LazyFiles, MAX_BUNDLE_BYTES, MAX_EXPORT_BYTES, messageText, readZip, zipStream } from "../../portability/bundle";
import type { ForeignFile } from "../../portability/foreign";
import { renderSkillMd, type SkillDraft } from "../../skills/forge";
import { CHAT_IMAGE_SCHEME, CHAT_IMAGE_TYPES, chatImageKey, chatImageKeys } from "../../stored-files";
import type { TaskRow } from "../../tasks/store";
import { Chat } from "../chat";
import { type ForeignChoices, type ImportReport, MAIN_CHAT_ID } from "./types";
import { Preferences } from "./preferences";
import { HubService } from "./service";
import { WEB_SEARCH_SETTING } from "./web-search";

type VersionRowLike = { name: string; version: number; draft_json: string } & Record<string, string | number | null>;

/**
 * Chats opened in one request. Opening a sleeping chat wakes it, and it then reads its settings
 * from D1. Doing that for every chat in one request failed on instances with many chats, so the
 * Backup page asks for a few at a time, each in a request of its own.
 */
const CHATS_PER_REQUEST = 5;
/** Chats read ahead for an export are dropped after this long. */
const READ_AHEAD_MS = 10 * 60_000;

interface ImportJob {
  id: string;
  bundle: Bundle;
  /** Chats still to import. One is taken off only once it is in, so a failed step can be repeated. */
  left: ChatExport[];
  report: ImportReport;
  finished: boolean;
}

/** An error the owner can read. Database errors name queries and ids: those go to the log only. */
function plainError(what: string, err: unknown): string {
  const e = err as { message?: string; cause?: { message?: string } } | null;
  const message = e?.message ?? String(err);
  console.error(`[backup] ${what} failed`, JSON.stringify({ error: message.slice(0, 300), cause: e?.cause?.message ?? null }));
  return /failed query|D1_|SQLITE|subrequest/i.test(message) ? "The database didn't answer. Nothing was lost: wait a minute, then try again." : message;
}

/** Settings → Backup: everything that is the owner's as one zip, and back. */
export class Backup extends HubService {
  /** Chats read ahead for an export (`?prepare=1`), as of their last activity. */
  #ahead = new Map<string, { updatedAt: number; readAt: number; messages: unknown[] }>();
  #job: ImportJob | null = null;
  #preferences = new Preferences(this.hub);

  /** The zip. With `?prepare=1`: read the next few chats, and say how many are ready. */
  async exportResponse(url: URL): Promise<Response> {
    try {
      if (url.searchParams.has("prepare")) return Response.json(await this.#readAhead());
      const files = await this.#listFiles();
      const bundle = await this.#collectBundle();
      this.#ahead.clear();
      return new Response(zipStream(bundle, { files, chatImages: this.#listImages(bundle.chats) }), {
        headers: {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${exportFileName(new Date())}"`,
          "cache-control": "no-store",
        },
      });
    } catch (err) {
      return Response.json({ error: plainError("export", err) }, { status: 500 });
    }
  }

  async #readAhead(): Promise<{ ready: number; total: number }> {
    const chats = this.hub.sql<{ id: string; updated_at: number }>`SELECT id, updated_at FROM chat_meta ORDER BY created_at`;
    const now = Date.now();
    for (const [id, c] of this.#ahead) if (now - c.readAt > READ_AHEAD_MS) this.#ahead.delete(id);
    const missing = chats.filter((c) => this.#ahead.get(c.id)?.updatedAt !== c.updated_at);
    for (const c of missing.slice(0, CHATS_PER_REQUEST)) {
      const messages = await (await this.hub.subAgent(Chat, c.id)).getMessages();
      this.#ahead.set(c.id, { updatedAt: c.updated_at, readAt: now, messages });
    }
    return { ready: chats.length - Math.max(0, missing.length - CHATS_PER_REQUEST), total: chats.length };
  }

  /**
   * `?steps=1` with the zip starts an import and answers `{ job, left, total }`; then `?job=<id>`
   * imports the next few chats, until it answers with the report. Without either, all in one go.
   */
  async importResponse(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const job = params.get("job");
    if (job) {
      if (this.#job?.id !== job) return Response.json({ error: "The import was interrupted. Import the same file again: what is already in stays, and nothing is added twice." }, { status: 410 });
      try {
        return Response.json(await this.#importStep(this.#job));
      } catch (err) {
        return Response.json({ error: plainError("import", err) }, { status: 500 });
      }
    }
    try {
      const len = Number(request.headers.get("content-length") ?? 0);
      if (len > MAX_BUNDLE_BYTES) throw new Error("That file is too large to import (over 80 MB).");
      // From Hermes or OpenClaw: the files the page picked, as JSON; first a preview, then the import.
      if ((request.headers.get("content-type") ?? "").includes("application/json")) {
        const body = (await request.json()) as { files?: ForeignFile[]; apply?: ForeignChoices };
        if (!Array.isArray(body.files)) throw new Error("Pick a folder first.");
        return Response.json(body.apply ? await this.hub.importForeign(body.files, body.apply) : await this.hub.previewForeign(body.files));
      }
      const bundle = readZip(new Uint8Array(await request.arrayBuffer()));
      if (params.has("steps")) {
        const report = await this.#importBasics(bundle);
        this.#job = { id: crypto.randomUUID(), bundle, left: [...bundle.chats], report, finished: false };
        return Response.json({ job: this.#job.id, left: bundle.chats.length, total: bundle.chats.length });
      }
      return Response.json(await this.importBundle(bundle));
    } catch (err) {
      return Response.json({ error: plainError("import", err) }, { status: 400 });
    }
  }

  /** Every workspace file, to be read when the zip gets to it. */
  async #listFiles(): Promise<LazyFiles["files"]> {
    const files: LazyFiles["files"] = [];
    let bytes = 0;
    const walk = async (dir: string) => {
      const entries = await this.hub.files.readdir(dir).catch(() => []); // a new workspace has no folder yet
      for (const e of entries) {
        const path = `${dir}/${e.name}`;
        if (e.isDirectory) await walk(path);
        else if (e.isFile) {
          bytes += e.size;
          if (bytes > MAX_EXPORT_BYTES) throw new Error("The workspace is too large to export in one file (over 1.5 GB). Download big files from Files first, then remove them.");
          // A file whose R2 object is gone is named in the manifest rather than failing the whole export.
          files.push({ path, read: () => this.hub.files.read(path).catch(() => null) });
        }
      }
    };
    await walk(WORKSPACE_ROOT);
    return files;
  }

  /** The images the chats' messages name. */
  #listImages(chats: ChatExport[]): LazyFiles["chatImages"] {
    const keys = new Set(chats.flatMap((c) => [...chatImageKeys(c.messages as { parts?: unknown[] }[])]));
    return [...keys].map((key) => {
      const image = {
        key,
        type: "application/octet-stream",
        read: async () => {
          const obj = await this.env.FILES?.get(this.hub.files.objectKey(key));
          if (!obj) return null;
          image.type = obj.httpMetadata?.contentType ?? image.type;
          return new Uint8Array(await obj.arrayBuffer());
        },
      };
      return image;
    });
  }

  /** Everything that is the owner's, and nothing secret (see portability/bundle.ts). Files and images go in separately. */
  async #collectBundle(): Promise<Bundle> {
    const db = createDb(this.env.DB);
    const memory = await db.query.memoryBlocks.findMany({ where: eq(schema.memoryBlocks.userId, this.hub.name) });
    const chats: ChatExport[] = [];
    for (const c of this.hub.sql<{ id: string; title: string; created_at: number; updated_at: number; archived_at: number | null; project_id: string | null }>`SELECT id, title, created_at, updated_at, archived_at, project_id FROM chat_meta ORDER BY created_at`) {
      const ahead = this.#ahead.get(c.id);
      const messages = ahead?.updatedAt === c.updated_at ? ahead.messages : await (await this.hub.subAgent(Chat, c.id)).getMessages();
      chats.push({
        id: c.id,
        title: c.title,
        createdAt: c.created_at,
        updatedAt: c.updated_at,
        ...(c.archived_at ? { archivedAt: c.archived_at } : {}),
        ...(c.project_id ? { projectId: c.project_id } : {}),
        messages,
      });
    }
    const { [WEB_SEARCH_SETTING]: _search, ...settings } = this.hub.settings();
    this.hub.skillStore.summaries(); // makes sure the forge tables exist
    const skills = {
      skills: this.hub.sql`SELECT * FROM forge_skills`.map((r) => ({ ...r })),
      versions: this.hub.sql<VersionRowLike>`SELECT * FROM forge_versions ORDER BY name, version`.map((r) => ({
        ...r,
        skill_md: renderSkillMd(JSON.parse(r.draft_json) as SkillDraft),
      })),
    };
    const bundle: Bundle = {
      manifest: { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, exportedAt: new Date().toISOString(), counts: {} },
      settings,
      preferences: await this.#preferences.collect(),
      memoryBlocks: memory.map((m) => ({ label: m.label, content: m.content })),
      rules: this.hub.learning.rules().map((r) => ({ text: r.text, active: r.active, provenance: r.provenance, createdAt: r.createdAt })),
      tasks: this.hub.taskStore.all().map((t) => ({ ...t, once_schedule_id: null, last_key: null })),
      skills,
      mcpServers: (await this.hub.listServers()).map((m) => ({ name: m.name, url: m.url, policy: m.policy })),
      channels: (await listIdentities(this.env, this.hub.name)).map((i) => ({ platform: i.platform, display: i.display })),
      chats,
      projects: this.hub.projects.all().map((p) => ({ id: p.id, name: p.name, slug: p.slug, instructions: p.instructions, createdAt: p.created_at })),
      files: [],
    };
    bundle.manifest.counts = {
      chats: chats.length,
      projects: bundle.projects?.length ?? 0,
      messages: chats.reduce((n, c) => n + c.messages.length, 0),
      skills: skills.skills.length,
      tasks: bundle.tasks.length,
      rules: bundle.rules.length,
    };
    return bundle;
  }

  /**
   * Merge an export into this assistant. Never deletes; where both have something, what is here
   * stays (an imported memory block that differs is saved as a file instead).
   */
  async importBundle(b: Bundle): Promise<ImportReport> {
    const r = await this.#importBasics(b);
    for (const c of b.chats) await this.#importChat(c, r);
    return this.#importRest(b, r);
  }

  async #importStep(job: ImportJob): Promise<{ left: number; total: number; report?: ImportReport }> {
    const total = job.bundle.chats.length;
    for (let i = 0; i < CHATS_PER_REQUEST && job.left.length; i++) {
      await this.#importChat(job.left[0]!, job.report);
      job.left.shift();
    }
    if (job.left.length) return { left: job.left.length, total };
    if (!job.finished) {
      await this.#importRest(job.bundle, job.report);
      job.finished = true;
      // The report stays, in case this answer is lost and asked for again; the files needn't.
      job.bundle = { ...job.bundle, files: [], chatImages: [] };
    }
    return { left: 0, total, report: job.report };
  }

  /** Everything before the chats: memory, rules, skills, tasks and projects. */
  async #importBasics(b: Bundle): Promise<ImportReport> {
    const r: ImportReport = { settings: [], chats: 0, messages: 0, projects: 0, files: 0, filesSkipped: 0, skills: 0, tasks: 0, rules: 0, memory: [], notes: [] };
    const now = Date.now();

    // Exports made before 0.8.0 have only these two settings.
    const old = { models: [], timezone: b.settings.timezone, noticePreference: b.settings.noticePreference };
    const { restored, notes } = await this.#preferences.restore(b.preferences ?? old);
    r.settings.push(...restored);
    r.notes.push(...notes);

    // Memory and instructions: fill empty blocks; keep a differing copy as a file.
    const memory = (label: string) => new D1BlockProvider(this.env, this.hub.name, label, "import");
    for (const m of b.memoryBlocks) {
      if (!m.content?.trim() || !/^[a-z_]{1,40}$/.test(m.label)) continue;
      const current = await memory(m.label).get();
      if (!current?.trim()) {
        await memory(m.label).set(m.content);
        r.memory.push(`${m.label}: restored`);
      } else if (current.trim() !== m.content.trim()) {
        const path = `${WORKSPACE_ROOT}/imports/${m.label}-${new Date(now).toISOString().slice(0, 10)}.md`;
        await this.hub.workspace.fs.mkdir(`${WORKSPACE_ROOT}/imports`, { recursive: true });
        await this.hub.workspace.fs.writeFile(path, new TextEncoder().encode(m.content));
        r.memory.push(`${m.label}: kept yours; the imported one is in ${path}`);
      }
    }

    // Rules: add the ones not already here.
    const have = new Set(this.hub.learning.rules().map((x) => x.text.toLowerCase()));
    for (const rule of b.rules) {
      if (!rule.text || have.has(rule.text.toLowerCase())) continue;
      try {
        const added = this.hub.learning.addRule(rule.text, { source: "owner", why: "Imported" }, Number(rule.createdAt) || now);
        if (!rule.active) this.hub.learning.setRuleActive(added.id, false);
        r.rules++;
      } catch (err) {
        r.notes.push(`Rule not imported: ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
    }

    // Skills: whole skills (every version) that are not here yet.
    for (const skill of b.skills.skills) {
      const name = String(skill.name);
      if (this.hub.skillStore.skill(name) || this.hub.skillStore.versions(name).length) continue;
      this.hub.skillStore.restore(skill as never, b.skills.versions.filter((v) => v.name === name) as never);
      r.skills++;
    }

    // Tasks: new ids only. A one-off time that has passed comes back paused.
    for (const t of b.tasks) {
      if (!t.id || this.hub.taskStore.get(String(t.id))) continue;
      const past = !t.repeat && typeof t.at === "number" && t.at < now;
      this.hub.taskStore.restore({ ...(t as unknown as TaskRow), enabled: past ? 0 : Number(t.enabled) });
      await this.hub.taskRuns.arm(String(t.id));
      r.tasks++;
    }

    // Projects: new ids only, keeping their folder name so the imported files land in them.
    for (const p of b.projects ?? []) {
      if (!/^[a-z0-9]{1,40}$/i.test(String(p?.id)) || this.hub.projects.get(p.id)) continue;
      try {
        this.hub.projects.create({ id: p.id, name: p.name, instructions: p.instructions, slug: p.slug, createdAt: p.createdAt });
        r.projects++;
      } catch (err) {
        r.notes.push(`Project "${String(p.name).slice(0, 80)}" not imported: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return r;
  }

  /** One chat: created if missing; messages are added by id (ones already here are skipped). */
  async #importChat(c: ChatExport, r: ImportReport): Promise<void> {
    if (!/^[a-z0-9]{1,40}$/i.test(c.id) || !Array.isArray(c.messages)) return;
    if (!this.hub.reflection.chatIds().has(c.id)) {
      await this.hub.spawn(c.id, c.title?.slice(0, 120) || "Imported chat", true);
      if (c.id !== MAIN_CHAT_ID && typeof c.archivedAt === "number") {
        this.hub.sql`UPDATE chat_meta SET archived_at = ${c.archivedAt} WHERE id = ${c.id}`;
      }
      if (c.id !== MAIN_CHAT_ID && c.projectId && this.hub.projects.get(c.projectId)) {
        this.hub.sql`UPDATE chat_meta SET project_id = ${c.projectId} WHERE id = ${c.id}`;
      }
      // The chat list keeps its order and its previews.
      const last = c.messages.map(messageText).filter(Boolean).at(-1);
      this.hub.sql`UPDATE chat_meta SET created_at = ${Number(c.createdAt) || Date.now()}, updated_at = ${Number(c.updatedAt) || Date.now()}, preview = ${last?.slice(0, 500) ?? null} WHERE id = ${c.id}`;
      r.chats++;
    }
    const chat = await this.hub.subAgent(Chat, c.id);
    const before = (await chat.getMessages()).length;
    await chat.addMessages(c.messages as never);
    r.messages += (await chat.getMessages()).length - before;
  }

  /** Everything after the chats: files, chat images and the notes for the owner. */
  async #importRest(b: Bundle, r: ImportReport): Promise<ImportReport> {
    // Files: new paths only.
    for (const f of b.files) {
      const path = safePath(f.path);
      if (await this.hub.files.stat(path)) {
        r.filesSkipped++;
        continue;
      }
      await this.hub.files.write(path, f.bytes);
      r.files++;
    }

    // Chat images: the messages name them by key, with no owner in it, so they go back under the same key.
    for (const img of b.chatImages ?? []) {
      const key = chatImageKey(`${CHAT_IMAGE_SCHEME}${img.key}`);
      if (!key || !this.env.FILES || !CHAT_IMAGE_TYPES.has(img.type)) continue;
      const objectKey = this.hub.files.objectKey(key);
      if (await this.env.FILES.head(objectKey)) continue;
      await this.env.FILES.put(objectKey, img.bytes, { httpMetadata: { contentType: img.type } });
    }
    if (r.files) void this.hub.docs.refresh(false).catch(() => {});

    if (b.mcpServers.length) r.notes.push(`Reconnect connectors in Settings → Connectors: ${b.mcpServers.map((m) => `${m.name} (${m.url})`).join(", ")}.`);
    if (b.channels.length) r.notes.push(`Link your apps again in Settings → Channels: ${[...new Set(b.channels.map((c) => c.platform))].join(", ")}.`);
    r.notes.push("Add your model API keys and skill secrets again; exports never contain them.");
    if (b.manifest.missing?.length) r.notes.push(`These files could not be read when the export was made, so they aren't in it: ${b.manifest.missing.slice(0, 20).join(", ")}${b.manifest.missing.length > 20 ? ", …" : ""}.`);
    this.hub.refresh();
    return r;
  }
}
