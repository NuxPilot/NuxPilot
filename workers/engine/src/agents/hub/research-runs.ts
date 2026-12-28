import type { SearchHit } from "../../doc-index";
import { isRelated, keywords, MAX_PRIOR, parseReport, type PriorReport, type ResearchProgress, type ResearchResult } from "../../research/report";
import type { ResearchView } from "../../research/store";
import { Chat } from "../chat";
import { Researcher } from "../researcher";
import { MAIN_CHAT_ID, MAX_EXPORT_SOURCE_BYTES } from "./types";
import { HubService } from "./service";

/** Deep research jobs, from start to report. */
export class ResearchRuns extends HubService {
  /** Start a research job: its Researcher facet runs `ResearchWorkflow`. Returns at once. */
  async startResearch(question: string, deliverTo: string | null = null, projectId: string | null = null, chatId: string | null = null): Promise<ResearchView & { folder: string }> {
    const project = this.hub.projects.get(projectId);
    if (projectId && !project) throw new Error("That project no longer exists.");
    const folder = project ? this.hub.projects.folder(project) : "/workspace/research";
    const row = this.hub.researchStore.create(question, deliverTo, project?.id ?? null, chatId);
    try {
      const researcher = await this.hub.subAgent(Researcher, `research-${row.id}`);
      this.hub.researchStore.started(row.id, await researcher.begin(row.question, project ? folder : undefined));
    } catch (err) {
      this.hub.researchStore.finish(row.id, { ok: false, error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
    return { ...this.hub.researchStore.view(this.hub.researchStore.get(row.id)!), folder };
  }

  async listResearch(): Promise<ResearchView[]> {
    await this.#settleStuckResearch();
    return this.hub.researchStore.all().map((r) => this.hub.researchStore.view(r));
  }

  /**
   * A job still "running" after 10 minutes may have finished without its result reaching us
   * (a lost hand-back): ask the workflow and settle the job from its output or error.
   */
  async #settleStuckResearch() {
    const stale = this.hub.researchStore.all().filter((r) => r.status === "running" && r.workflow_id && Date.now() - r.created_at > 10 * 60_000);
    for (const r of stale) {
      try {
        const researcher = await this.hub.subAgent(Researcher, `research-${r.id}`);
        const st = await researcher.workflowState(r.workflow_id!);
        if (st.status === "complete" && st.output) await this.finishResearch(r.id, { ok: true, result: st.output as ResearchResult });
        else if (st.status === "errored" || st.status === "terminated") {
          await this.finishResearch(r.id, { ok: false, error: st.error ?? `The research ${st.status}.` });
        }
      } catch (err) {
        console.warn("[research] could not check", JSON.stringify({ id: r.id, error: String(err) }));
      }
    }
  }

  /** Stop a running job. Nothing is delivered; what it found so far is dropped. */
  async stopResearch(id: string): Promise<void> {
    const row = this.hub.researchStore.get(id);
    if (!row || row.status !== "running") return;
    this.hub.researchStore.stop(id);
    if (row.workflow_id && this.hub.hasSubAgent(Researcher, `research-${id}`)) {
      await (await this.hub.subAgent(Researcher, `research-${id}`)).stop(row.workflow_id);
    }
  }

  /** Forget a job and its conversation. A saved report stays in Files. */
  async deleteResearch(id: string): Promise<boolean> {
    if (!this.hub.researchStore.get(id)) return false;
    await this.stopResearch(id);
    this.hub.researchStore.delete(id);
    if (this.hub.hasSubAgent(Researcher, `research-${id}`)) await this.hub.deleteSubAgent(Researcher, `research-${id}`);
    return true;
  }

  /**
   * Earlier reports a research job can build on. In a project: the reports in its folder, newest
   * first. Otherwise: the past research reports that best match the question (at most 3).
   */
  async priorReports(jobId: string): Promise<PriorReport[]> {
    const job = this.hub.researchStore.get(jobId);
    if (!job) return [];
    const project = this.hub.projects.get(job.project_id);
    const read = async (path: string) => {
      const stat = (await this.hub.workspace.fs.stat(path).catch(() => null)) as { size?: number } | null;
      if (!stat || (stat.size ?? 0) > MAX_EXPORT_SOURCE_BYTES) return null;
      return parseReport(path, new TextDecoder().decode(await new Response(await this.hub.workspace.fs.readFile(path)).arrayBuffer()));
    };
    const found: PriorReport[] = [];
    if (project) {
      const paths: string[] = [];
      const walk = async (dir: string, depth: number) => {
        const entries = await this.hub.workspace.fs.readdir(dir).catch(() => [] as { name: string; isDirectory: boolean; isFile: boolean }[]);
        for (const e of entries) {
          if (paths.length >= 60) return;
          if (e.isDirectory && depth < 2) await walk(`${dir}/${e.name}`, depth + 1);
          else if (e.isFile && /\.md$/i.test(e.name)) paths.push(`${dir}/${e.name}`);
        }
      };
      await walk(this.hub.projects.folder(project), 0);
      for (const path of paths) {
        const r = await read(path).catch(() => null);
        if (r) found.push(r);
      }
      found.sort((a, b) => b.date.localeCompare(a.date) || a.path.localeCompare(b.path));
      return found.slice(0, MAX_PRIOR);
    }
    // Search on the question's meaningful words, then keep only reports actually about them (the
    // search alone matches any shared word, bylines included).
    const terms = keywords(job.question).join(" ");
    if (!terms) return [];
    const hits = (await this.hub.docs.search(terms, 12, "/workspace/research/").catch(() => [])) as SearchHit[];
    for (const h of hits) {
      const r = await read(h.path).catch(() => null);
      if (r && isRelated(r, job.question)) found.push(r);
      if (found.length >= 3) break;
    }
    return found;
  }

  /** From the Researcher, as the workflow reports progress. */
  async researchProgress(id: string, progress: ResearchProgress): Promise<void> {
    this.hub.researchStore.progress(id, progress);
  }

  /** The result also goes to the chat that asked, where the owner will look for it. Main gets it anyway. */
  async #tellChat(chatId: string | null, webText: string, preview: string): Promise<void> {
    if (!chatId || chatId === MAIN_CHAT_ID || !this.hub.hasSubAgent(Chat, chatId)) return; // none, or deleted since
    try {
      await (await this.hub.subAgent(Chat, chatId)).deliverNotice(webText, { channel: "web" });
      await this.hub.recordChatTurn(chatId, { preview, firstUserText: "" });
    } catch (err) {
      console.warn("[research] could not post in the chat that asked", JSON.stringify({ chatId, error: String(err) }));
    }
  }

  /** From the Researcher when the workflow ends: record and deliver once. */
  async finishResearch(id: string, outcome: { ok: true; result: ResearchResult } | { ok: false; error: string }): Promise<void> {
    if (!this.hub.researchStore.finish(id, outcome)) return;
    const row = this.hub.researchStore.get(id)!;
    try {
      if (outcome.ok) {
        const r = outcome.result;
        const text = `Research: ${r.title}\n\n${r.summary}\n\nFull report (${r.sources} sources): \`${r.path}\``;
        // In Main it can be opened with a click: the same page as "Open report" under Tasks.
        const page = `/agents/hub/${encodeURIComponent(this.hub.name)}/download?${new URLSearchParams({ kind: "file", ref: r.path, format: "html", inline: "1" })}`;
        const webText = `${text}\n\n[Open report](${page})`;
        await this.#tellChat(row.chat_id, webText, text);
        await this.hub.notifyOwner(text, { prefer: row.deliver_to, markdown: true, webText });
      } else {
        console.warn("[research] failed", JSON.stringify({ id, error: outcome.error }));
        const text = `Research failed: "${row.question.slice(0, 120)}"\n${outcome.error}`;
        await this.#tellChat(row.chat_id, text, text);
        await this.hub.notifyOwner(text, { prefer: "web" });
      }
    } finally {
      this.hub.refresh();
    }
  }
}
