import { isFakeModel } from "../../models/fake";
import { createDb, DEFAULT_ASSISTANT_NAME, getAssistantName } from "@nuxpilot/db";
import { withoutEnd } from "@nuxpilot/shared";
import { generateText } from "ai";
import { convertToText, isConvertible } from "../../doc-index";
import { withMainHeading } from "../../page-headings";
import { safePath } from "../../files";
import { withFallback } from "../../models/fallback";
import { loadSmallJobProfiles } from "../../models/profiles";
import { resolveModel } from "../../models/registry";
import { checkDraft, draftFromSkillMd, type SkillDraft } from "../../skills/forge";
import {
  describeSource,
  DRAFT_SYSTEM,
  draftFromModel,
  draftPrompt,
  fakeSkillMd,
  htmlToText as pageToText,
  type LearnSource,
  looksLikeSkillMd,
  parseSource,
  pickSkillFiles,
  skillFolders,
  skillName,
} from "../../skills/learn";
import { CHAT_IMAGE_TYPES, mimeOf } from "../../stored-files";
import { recordUsage } from "../../usage";
import { HubService } from "./service";

/** The largest source learn_skill reads. */
const LEARN_MAX_BYTES = 10 * 1024 * 1024;

/** learn_skill: a web page, a document or a GitHub repository becomes a draft skill. */
export class SkillLearning extends HubService {
  /**
   * RPC from a chat's learn_skill tool. Reads the source, makes a skill from it (imported as it
   * is when the source already is one, else written by the background model) and stores it as a
   * proposal. Never approved here: it came from outside, so the owner reads it on Skills first.
   * Nothing runs: drafts have no scripts or hosts, so no fixtures run with what was read.
   */
  async learnSkill(source: string, focus: string | null, fromChat: string, name: string | null = null): Promise<{ name: string; version: number; from: string; imported: boolean; skipped: string[] }> {
    const src = parseSource(source);
    const wanted = name?.trim() ? skillName(name) : null;
    const from = describeSource(src);
    let draft: SkillDraft;
    let imported = false;
    let skipped: string[] = [];
    if (src.kind === "github") {
      const r = await this.#learnFromGithub(src);
      if ("draft" in r) {
        ({ draft, skipped } = r);
        imported = true;
      } else draft = await this.#draftSkill(from, r.text, focus, fromChat);
    } else {
      const text = src.kind === "file" ? await this.#learnFileText(src.path) : await this.#learnUrlText(src.url);
      const asIs = looksLikeSkillMd(text) ? (() => { try { return draftFromSkillMd(text); } catch { return null; } })() : null;
      if (asIs) {
        draft = asIs;
        imported = true;
      } else draft = await this.#draftSkill(from, text, focus, fromChat);
    }
    if (wanted) draft = checkDraft({ ...draft, name: wanted });
    const assistant = await getAssistantName(createDb(this.env.DB), this.hub.name).catch(() => DEFAULT_ASSISTANT_NAME);
    const note =
      `Learned from ${from}. ${imported ? "Copied as it was written there" : `Written by ${assistant} from it`}; it came from outside, so read it before approving.` +
      (skipped.length ? ` Not copied (scripts need tests first): ${skipped.slice(0, 8).join(", ")}${skipped.length > 8 ? ", …" : ""}.` : "");
    const row = this.hub.skillStore.addVersion(draft, null, "learned", note);
    this.hub.refresh();
    return { name: draft.name, version: row.version, from, imported, skipped };
  }

  async #learnGet(url: string, accept: string): Promise<Response> {
    let res: Response;
    try {
      res = await this.hub.learnFetch(url, { headers: { "user-agent": "NuxPilot/1.0 (personal assistant)", accept }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      throw new Error(`Couldn't reach ${new URL(url).hostname}: ${String(err).slice(0, 200)}`, { cause: err });
    }
    return res;
  }

  async #learnBytes(res: Response): Promise<Uint8Array> {
    if (Number(res.headers.get("content-length") ?? 0) > LEARN_MAX_BYTES) throw new Error("That source is over 10 MB, too large to learn from.");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > LEARN_MAX_BYTES) throw new Error("That source is over 10 MB, too large to learn from.");
    return bytes;
  }

  /** A web page or a PDF on the web, as text. */
  async #learnUrlText(url: string): Promise<string> {
    const res = await this.#learnGet(url, "text/html,text/markdown,text/plain,application/pdf;q=0.9,*/*;q=0.5");
    if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}${res.status === 401 || res.status === 403 ? " (it may need a sign-in)" : ""}.`);
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const bytes = await this.#learnBytes(res);
    const isPdf = type === "application/pdf" || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
    let text: string;
    if (isPdf) {
      const r = await convertToText(this.env.AI, "source.pdf", bytes, "application/pdf");
      if ("error" in r) throw new Error(`Couldn't read that PDF: it ${r.error}.`);
      text = r.text;
    } else {
      const raw = new TextDecoder().decode(bytes);
      const html = type.includes("html") || /^\s*<(!doctype|html)/i.test(raw);
      text = html ? await this.#htmlText(bytes, raw) : raw;
    }
    if (text.replace(/\s+/g, " ").trim().length < 200) {
      throw new Error("There is too little text there to learn from. It may need the browser or a sign-in: open it with the browser, save what matters to a file, and learn from that file.");
    }
    return text;
  }

  async #htmlText(bytes: Uint8Array, raw: string): Promise<string> {
    if (this.env.AI && !this.hub.skillDrafter) {
      try {
        const r = await this.env.AI.toMarkdown({ name: "page.html", blob: new Blob([bytes], { type: "text/html" }) });
        if (r.format !== "error" && r.data.trim()) return withMainHeading(raw, r.data);
      } catch (err) {
        console.warn("[learn] toMarkdown failed, using plain text", String(err).slice(0, 200));
      }
    }
    return pageToText(raw);
  }

  /** A workspace file (Markdown, text, PDF, Office document) as text. */
  async #learnFileText(input: string): Promise<string> {
    const path = safePath(input);
    const stat = await this.hub.files.stat(path);
    if (!stat?.isFile) throw new Error(`No such file: ${path}`);
    if (stat.size > LEARN_MAX_BYTES) throw new Error(`${path} is over 10 MB, too large to learn from.`);
    const bytes = await this.hub.files.read(path);
    if (isConvertible(path)) {
      const r = await convertToText(this.env.AI, path, bytes);
      if ("error" in r) throw new Error(`Couldn't read ${path}: it ${r.error}.`);
      return r.text;
    }
    const type = stat.pointer?.type ?? mimeOf(path);
    if (CHAT_IMAGE_TYPES.has(type)) throw new Error("That is a picture. Learn from text: a page, a document or a PDF.");
    const raw = new TextDecoder().decode(bytes);
    return /\.html?$/i.test(path) ? pageToText(raw) : raw;
  }

  /** A public GitHub repository: its skill (SKILL.md) as it is, or its README as text to learn from. */
  async #learnFromGithub(src: Extract<LearnSource, { kind: "github" }>): Promise<{ draft: SkillDraft; skipped: string[] } | { text: string }> {
    const repoUrl = `https://github.com/${src.owner}/${src.repo}`;
    const api = async <T>(path: string): Promise<T> => {
      const res = await this.#learnGet(`https://api.github.com/repos/${src.owner}/${src.repo}${path}`, "application/vnd.github+json");
      if (res.status === 404) throw new Error(`Couldn't find ${repoUrl}${src.ref ? ` (branch ${src.ref})` : ""}. Only public repositories can be read.`);
      if (res.status === 403 || res.status === 429) throw new Error("GitHub is limiting requests right now. Try again in an hour.");
      if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
      return (await res.json()) as T;
    };
    const ref = src.ref ?? (await api<{ default_branch?: string }>("")).default_branch ?? "main";
    const tree = await api<{ tree?: { path: string; type: string; size?: number }[]; truncated?: boolean }>(`/git/trees/${encodeURIComponent(ref)}?recursive=1`);
    const blobs = (tree.tree ?? []).filter((t) => t.type === "blob");
    const paths = blobs.map((t) => t.path);
    const raw = async (path: string): Promise<string> => {
      const res = await this.#learnGet(`https://raw.githubusercontent.com/${src.owner}/${src.repo}/${encodeURIComponent(ref)}/${path.split("/").map(encodeURIComponent).join("/")}`, "text/plain");
      if (!res.ok) throw new Error(`Couldn't read ${path} from GitHub (${res.status}).`);
      return new TextDecoder().decode(await this.#learnBytes(res));
    };
    const dir = withoutEnd(src.dir, "/");
    const folders = skillFolders(paths, dir);
    const folder = folders.length === 1 ? folders[0]! : folders.includes(dir) ? dir : null;
    if (folder === null && folders.length > 1) {
      const list = folders.slice(0, 15).map((f) => f || "(top folder)").join(", ");
      throw new Error(
        `That repository holds ${folders.length} skills. Learn one at a time: give its folder link, like ${repoUrl}/tree/${ref}/${folders[0]}. ` +
          `The skills: ${list}${folders.length > 15 ? ", …" : ""}.`,
      );
    }
    if (folder !== null) {
      const md = await raw(folder ? `${folder}/SKILL.md` : "SKILL.md");
      const base = draftFromSkillMd(md, folder.split("/").pop() || src.repo.toLowerCase());
      const pick = pickSkillFiles(paths, folder);
      const sizes = new Map(blobs.map((b) => [b.path, b.size ?? 0]));
      const references: { path: string; content: string }[] = [];
      const skipped = [...pick.skipped];
      let total = 0;
      for (const r of pick.references) {
        const size = sizes.get(r.from) ?? 0;
        if (total + size > 180_000) {
          skipped.push(r.from.slice(folder ? folder.length + 1 : 0));
          continue;
        }
        references.push({ path: r.to, content: await raw(r.from) });
        total += size;
      }
      return { draft: checkDraft({ ...base, references }), skipped };
    }
    const readme = paths.find((p) => p.slice(0, dir ? dir.length + 1 : 0) === (dir ? `${dir}/` : "") && /^readme(\.(md|markdown|txt|rst))?$/i.test(p.slice(dir ? dir.length + 1 : 0)));
    if (!readme) throw new Error(`${repoUrl}${dir ? `/${dir}` : ""} has no SKILL.md and no README to learn from.`);
    return { text: await raw(readme) };
  }

  /** The background model writes the skill from the source text. */
  async #draftSkill(from: string, text: string, focus: string | null, fromChat: string): Promise<SkillDraft> {
    const prompt = draftPrompt(from, text, focus);
    let answer: string;
    if (this.hub.skillDrafter) answer = await this.hub.skillDrafter(prompt);
    else if (isFakeModel(this.env)) answer = fakeSkillMd(text, focus);
    else {
      const { main, backup } = await loadSmallJobProfiles(this.env, this.hub.name);
      let profile = main;
      const model = withFallback(
        resolveModel(this.env, profile, { agent: "learn", user: this.hub.name }),
        backup ? resolveModel(this.env, backup, { agent: "learn", user: this.hub.name }) : null,
        { onFallback: () => { if (backup) profile = backup; } },
      );
      const r = await generateText({ model, system: DRAFT_SYSTEM, prompt, maxOutputTokens: 3000 });
      await recordUsage(this.env, { userId: this.hub.name, chatId: fromChat, agent: "learn", profile, usage: r.usage }).catch(() => {});
      answer = r.text;
    }
    try {
      return draftFromModel(answer, from, text);
    } catch (err) {
      // One plain retry is rarely better than telling the model what went wrong.
      throw new Error(`The skill didn't come out right (${err instanceof Error ? err.message : String(err)}). Try again, perhaps with a narrower focus.`, { cause: err });
    }
  }
}
