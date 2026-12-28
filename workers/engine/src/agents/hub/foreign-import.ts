import { assistantNameKey, cleanAssistantName, createDb, schema, writeAudit, writeMemoryBlock } from "@nuxpilot/db";
import { MEMORY_BLOCK_CHARS } from "@nuxpilot/shared";
import { safePath, WORKSPACE_ROOT } from "../../files";
import { clip } from "../../learning/signals";
import { D1BlockProvider } from "../../memory";
import { type ForeignFile, type ForeignPlan, newEntries, planForeignImport, SOURCE_LABEL } from "../../portability/foreign";
import { checkDraft, draftFromSkillMd, type SkillDraft } from "../../skills/forge";
import { validTimezone } from "../../tasks/schedule";
import type { ForeignChoices, ForeignPreview, ForeignReport } from "./types";
import { HubService } from "./service";

/** Moving from Hermes or OpenClaw (portability/foreign.ts). */
export class ForeignImport extends HubService {
  static readonly BLOCK_CHARS: Record<string, number> = MEMORY_BLOCK_CHARS;

  #foreignPlan(files: ForeignFile[]): ForeignPlan {
    const plan = planForeignImport(files);
    if ("error" in plan) throw new Error(plan.error);
    return plan;
  }

  /** Each picked skill as a draft (or why it can't be one). */
  #foreignDrafts(plan: ForeignPlan): { folder: string; draft?: SkillDraft; problem?: string; skipped: string[] }[] {
    return plan.skills.map((s) => {
      try {
        const base = draftFromSkillMd(s.markdown, s.folder.split("/").pop());
        return { folder: s.folder, draft: checkDraft({ ...base, references: s.references }), skipped: s.skipped };
      } catch (err) {
        return { folder: s.folder, problem: err instanceof Error ? err.message : String(err), skipped: s.skipped };
      }
    });
  }

  async #blockText(label: string): Promise<string> {
    return (await new D1BlockProvider(this.env, this.hub.name, label, "import").get()) ?? "";
  }

  /** What would come across, for the owner to choose from. Changes nothing. */
  async previewForeign(files: ForeignFile[]): Promise<ForeignPreview> {
    const plan = this.#foreignPlan(files);
    const tasks = this.hub.taskStore.all();
    return {
      source: SOURCE_LABEL[plan.source],
      aboutYou: newEntries(await this.#blockText("memory"), plan.aboutYou),
      notes: newEntries(await this.#blockText("notes"), plan.notes),
      persona: plan.persona ? clip(plan.persona, 1200) : null,
      name: plan.name,
      skills: this.#foreignDrafts(plan).map((d) => ({
        name: d.draft?.name ?? d.folder.split("/").pop() ?? d.folder,
        description: d.draft ? clip(d.draft.description, 200) : "",
        references: d.draft?.references.length ?? 0,
        skipped: d.skipped.length,
        exists: Boolean(d.draft && (this.hub.skillStore.skill(d.draft.name) || this.hub.skillStore.versions(d.draft.name).length)),
        problem: d.problem ?? null,
      })),
      tasks: plan.tasks.map((t) => ({
        title: t.title,
        schedule: t.schedule,
        becomes: t.repeat ?? (t.at ? `once, ${t.at.slice(0, 16).replace("T", " ")} UTC` : null),
        problem: t.problem ?? (tasks.some((x) => x.title === t.title) ? "a task with this name is already here" : null),
      })),
      files: plan.files.length,
      remarks: plan.remarks,
    };
  }

  /**
   * Bring across what the owner ticked. Adds, never replaces: facts and notes are appended (what
   * doesn't fit goes to a file), skills arrive as proposals to read and approve, and scheduled
   * jobs arrive paused.
   */
  async importForeign(files: ForeignFile[], choose: ForeignChoices): Promise<ForeignReport> {
    const plan = this.#foreignPlan(files);
    const label = SOURCE_LABEL[plan.source];
    const db = createDb(this.env.DB);
    const r: ForeignReport = { source: label, facts: 0, notes: 0, persona: false, name: null, skills: 0, tasks: 0, files: 0, notesForYou: [] };
    const day = new Date().toISOString().slice(0, 10);
    const overflow = async (what: string, text: string) => {
      const path = `${WORKSPACE_ROOT}/imported/${plan.source}/${what}-did-not-fit-${day}.md`;
      await this.hub.files.write(path, text);
      r.notesForYou.push(`Some ${what === "memory" ? "facts" : what} didn't fit and are in ${path}.`);
    };

    const append = async (block: "memory" | "notes", entries: string[]) => {
      const current = (await this.#blockText(block)).trimEnd();
      const add = newEntries(current, entries);
      if (!add.length) return 0;
      const max = ForeignImport.BLOCK_CHARS[block]!;
      const fits: string[] = [];
      const rest: string[] = [];
      let text = current ? `${current}\n` : "";
      for (const e of add) {
        if (!rest.length && text.length + e.length + 1 <= max) {
          text += `${e}\n`;
          fits.push(e);
        } else rest.push(e);
      }
      if (fits.length) await writeMemoryBlock(db, { userId: this.hub.name, label: block, content: text.trimEnd(), actor: "owner", chatId: null });
      if (rest.length) await overflow(block, rest.join("\n\n"));
      return fits.length;
    };
    if (choose.aboutYou) r.facts = await append("memory", plan.aboutYou);
    if (choose.notes) r.notes = await append("notes", plan.notes);

    if (choose.persona && plan.persona) {
      const current = (await this.#blockText("instructions")).trimEnd();
      const add = `## From ${label} (its SOUL.md)\n${plan.persona}`;
      if (!current.includes(plan.persona.slice(0, 200))) {
        const next = `${current}${current ? "\n\n" : ""}${add}`;
        if (next.length <= ForeignImport.BLOCK_CHARS.instructions!) {
          await writeMemoryBlock(db, { userId: this.hub.name, label: "instructions", content: next, actor: "owner", chatId: null });
          r.persona = true;
        } else await overflow("instructions", add);
      }
    }

    if (choose.name && plan.name) {
      const name = cleanAssistantName(plan.name);
      if (name) {
        await db
          .insert(schema.settings)
          .values({ key: assistantNameKey(this.hub.name), valueJson: JSON.stringify(name) })
          .onConflictDoUpdate({ target: schema.settings.key, set: { valueJson: JSON.stringify(name), updatedAt: new Date() } });
        r.name = name;
      }
    }

    if (choose.skills) {
      for (const d of this.#foreignDrafts(plan)) {
        if (!d.draft || this.hub.skillStore.skill(d.draft.name) || this.hub.skillStore.versions(d.draft.name).length) continue;
        const note =
          `Imported from ${label} (${d.folder}); read it before approving.` +
          (d.skipped.length ? ` Not copied (scripts need tests first): ${d.skipped.slice(0, 8).join(", ")}${d.skipped.length > 8 ? ", …" : ""}.` : "");
        this.hub.skillStore.addVersion(d.draft, null, "import", note);
        r.skills++;
      }
      if (r.skills) r.notesForYou.push(`Read the imported skills on the Skills page and approve the ones you want: until then ${await this.hub.assistantName()} doesn't use them.`);
    }

    if (choose.tasks) {
      const tz = await this.hub.ownerTimezone();
      for (const t of plan.tasks) {
        if (t.problem || this.hub.taskStore.all().some((x) => x.title === t.title)) continue;
        try {
          const fields = this.hub.taskStore.validate(
            { title: t.title, kind: "task", body: t.body, repeat: t.repeat, at: t.at, timezone: t.timezone && validTimezone(t.timezone) ? t.timezone : null, deliverTo: null },
            tz,
          );
          const row = this.hub.taskStore.insert(fields);
          this.hub.taskStore.setEnabled(row.id, false);
          await this.hub.taskRuns.arm(row.id);
          r.tasks++;
        } catch (err) {
          r.notesForYou.push(`"${t.title}" wasn't imported: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (r.tasks) r.notesForYou.push("Imported tasks are paused. Turn each one on in Tasks when you're happy with it.");
    }

    if (choose.files) {
      for (const f of plan.files) {
        const path = safePath(`${WORKSPACE_ROOT}/${f.path}`);
        if (await this.hub.files.stat(path)) continue;
        await this.hub.files.write(path, f.text);
        r.files++;
      }
      if (r.files) {
        void this.hub.docs.refresh(false).catch(() => {});
        r.notesForYou.push(`The original files are in Files under imported/${plan.source}/.`);
      }
    }

    await writeAudit(db, {
      userId: this.hub.name,
      action: "import.foreign",
      target: plan.source,
      detail: { ...r, notesForYou: undefined },
    });
    this.hub.refresh();
    return r;
  }
}
