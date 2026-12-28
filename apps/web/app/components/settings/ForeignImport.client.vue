<script setup lang="ts">
import { repeatText } from "@nuxpilot/shared";
import { computed, reactive, ref } from "vue";

/**
 * Settings → Backup: move from Hermes Agent or OpenClaw. The owner picks the old assistant's
 * folder; only the files on WANTED are read in the browser and sent (the same list as the
 * engine's portability/foreign.ts, which checks again), so secrets never leave the computer.
 * A preview comes first; then only what the owner ticks is imported.
 */
const props = defineProps<{ userId: string }>();
const dialogs = useDialogs();
const assistant = useAssistantName();
const base = computed(() => `/agents/hub/${encodeURIComponent(props.userId)}`);

interface Preview {
  source: string;
  aboutYou: string[];
  notes: string[];
  persona: string | null;
  name: string | null;
  skills: { name: string; description: string; references: number; skipped: number; exists: boolean; problem: string | null }[];
  tasks: { title: string; schedule: string; becomes: string | null; problem: string | null }[];
  files: number;
  remarks: string[];
}
interface Report {
  source: string;
  facts: number;
  notes: number;
  persona: boolean;
  name: string | null;
  skills: number;
  tasks: number;
  files: number;
  notesForYou: string[];
}

const WANTED: RegExp[] = [
  /^(SOUL|USER|MEMORY|IDENTITY|AGENTS|TOOLS|HEARTBEAT|BOOT)\.md$/,
  /^memories\/(MEMORY|USER)\.md$/,
  /^memory\/[^/]+\.md$/,
  /^cron\/jobs\.json$/,
  /^skills\/(?!\.)(?:[^/]+\/){1,4}[^/]+\.(md|markdown|txt|json|csv|js|mjs|cjs|ts|py|sh|rb|go)$/,
];
const SCRIPT = /\.(js|mjs|cjs|ts|py|sh|rb|go)$/;
const MAX_FILE = 256_000;

const input = ref<HTMLInputElement | null>(null);
const files = ref<{ path: string; text: string }[]>([]);
const preview = ref<Preview | null>(null);
const report = ref<Report | null>(null);
const busy = ref<"" | "read" | "import">("");
const choose = reactive({ aboutYou: true, notes: true, persona: false, name: false, skills: true, tasks: true, files: true });

/** "hermes/memories/USER.md" → "memories/USER.md"; "workspace/" is taken off too. */
function relative(f: File): string {
  const p = (f.webkitRelativePath || f.name).replace(/\\/g, "/");
  return p.split("/").slice(1).join("/").replace(/^workspace\//, "");
}

async function picked(event: Event) {
  const list = [...((event.target as HTMLInputElement).files ?? [])];
  (event.target as HTMLInputElement).value = "";
  if (!list.length) return;
  busy.value = "read";
  preview.value = null;
  report.value = null;
  try {
    const out: { path: string; text: string }[] = [];
    for (const f of list) {
      const path = relative(f);
      if (/(^|\/)profiles\//.test(path) || !WANTED.some((re) => re.test(path))) continue;
      // Scripts aren't imported: only their names are sent, so the preview can say so.
      out.push({ path, text: SCRIPT.test(path) ? "" : (await f.slice(0, MAX_FILE).text()) });
      if (out.length >= 2000) break;
    }
    if (!out.length) throw new Error("Nothing to import in that folder. Pick ~/.hermes for Hermes, or ~/.openclaw/workspace for OpenClaw.");
    files.value = out;
    preview.value = await send<Preview>({ files: out });
    Object.assign(choose, {
      aboutYou: preview.value.aboutYou.length > 0,
      notes: preview.value.notes.length > 0,
      persona: false,
      name: false,
      skills: preview.value.skills.some((s) => !s.exists && !s.problem),
      tasks: preview.value.tasks.some((t) => !t.problem),
      files: preview.value.files > 0,
    });
  } catch (e) {
    dialogs.fail("Could not read that folder", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function send<T>(body: unknown): Promise<T> {
  const res = await fetch(`${base.value}/import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `Failed (${res.status})`);
  return out;
}

const anything = computed(() => Object.values(choose).some(Boolean));

async function run() {
  busy.value = "import";
  try {
    report.value = await send<Report>({ files: files.value, apply: { ...choose } });
    preview.value = null;
    files.value = [];
    dialogs.ok(`Imported from ${report.value.source}`);
  } catch (e) {
    dialogs.fail("Could not import", errorText(e));
  } finally {
    busy.value = "";
  }
}

const importable = (p: Preview) => ({
  skills: p.skills.filter((s) => !s.exists && !s.problem).length,
  tasks: p.tasks.filter((t) => !t.problem).length,
});
</script>

<template>
  <UPageCard title="Move from Hermes or OpenClaw" variant="subtle">
    <template #description>
      Bring what your old assistant knew about you to {{ assistant }}: memory, its notes, skills and scheduled jobs. You see everything first and choose what comes across.
    </template>
    <ul class="text-sm text-muted list-disc ps-5 flex flex-col gap-1">
      <li><strong>Hermes:</strong> pick the <code>.hermes</code> folder in your home folder.</li>
      <li><strong>OpenClaw:</strong> pick <code>.openclaw/workspace</code> in your home folder.</li>
      <li>These folders are hidden. On a Mac press Cmd+Shift+. in the folder picker to show them; on Windows they are under C:\Users\&lt;you&gt;.</li>
      <li>
        Your browser asks whether to upload the folder. Only memory, persona, skill and schedule files are read; secrets such as <code>.env</code>, <code>auth.json</code>,
        logins and chat sessions never leave your computer.
      </li>
    </ul>
    <input ref="input" type="file" webkitdirectory multiple class="hidden" data-foreign-folder @change="picked" />
    <UButton icon="i-lucide-folder-open" label="Pick a folder" color="neutral" variant="outline" :loading="busy === 'read'" class="self-start" @click="input?.click()" />

    <div v-if="preview" class="flex flex-col gap-4 text-sm" data-foreign-preview>
      <p class="font-medium">Found in your {{ preview.source }} folder. Tick what to bring across:</p>

      <UCheckbox v-model="choose.aboutYou" :disabled="!preview.aboutYou.length" :label="`What it knew about you (${preview.aboutYou.length} new)`" description="Added to &quot;About you&quot;. Things already there are skipped." />
      <ul v-if="preview.aboutYou.length" class="ps-8 text-xs text-muted list-disc flex flex-col gap-0.5 max-h-40 overflow-y-auto">
        <li v-for="(e, i) in preview.aboutYou" :key="i" class="whitespace-pre-wrap">{{ e.replace(/^- /, "") }}</li>
      </ul>

      <UCheckbox v-if="preview.notes.length" v-model="choose.notes" :label="`Its own working notes (${preview.notes.length})`" :description="`Added to ${assistant}'s notes.`" />

      <UCheckbox
        v-if="preview.persona"
        v-model="choose.persona"
        label="Its personality (SOUL.md)"
        :description="`Added to your standing instructions. Off by default: it may not fit ${assistant}.`"
      />
      <pre v-if="preview.persona && choose.persona" class="ms-8 text-xs bg-default rounded p-2 whitespace-pre-wrap max-h-40 overflow-y-auto">{{ preview.persona }}</pre>

      <UCheckbox v-if="preview.name" v-model="choose.name" :label="`Its name: ${preview.name}`" :description="`Renames ${assistant} to ${preview.name}.`" />

      <template v-if="preview.skills.length">
        <UCheckbox
          v-model="choose.skills"
          :disabled="!importable(preview).skills"
          :label="`Skills (${importable(preview).skills} of ${preview.skills.length})`"
          description="They arrive as proposals on the Skills page: read and approve each one before it's used."
        />
        <ul class="ps-8 text-xs flex flex-col gap-0.5 max-h-48 overflow-y-auto">
          <li v-for="s in preview.skills" :key="s.name" :class="s.exists || s.problem ? 'text-muted line-through' : ''">
            <span class="font-medium">{{ s.name }}</span>
            <span class="text-muted"> · {{ s.problem ?? (s.exists ? "already here" : s.description) }}{{ s.skipped ? ` · ${s.skipped} script${s.skipped === 1 ? "" : "s"} not copied` : "" }}</span>
          </li>
        </ul>
      </template>

      <template v-if="preview.tasks.length">
        <UCheckbox
          v-model="choose.tasks"
          :disabled="!importable(preview).tasks"
          :label="`Scheduled jobs (${importable(preview).tasks} of ${preview.tasks.length})`"
          description="They arrive paused, so nothing runs until you turn it on in Tasks."
        />
        <ul class="ps-8 text-xs flex flex-col gap-0.5 max-h-48 overflow-y-auto">
          <li v-for="t in preview.tasks" :key="t.title" :class="t.problem ? 'text-muted' : ''">
            <span class="font-medium">{{ t.title }}</span>
            <span class="text-muted"> · {{ t.problem ? `not imported: ${t.problem}` : repeatText(t.becomes ?? "") }}</span>
          </li>
        </ul>
      </template>

      <UCheckbox v-if="preview.files" v-model="choose.files" :label="`Copies of the original files (${preview.files})`" description="Saved in Files under imported/, where they can be searched." />

      <p v-for="r in preview.remarks" :key="r" class="text-xs text-muted">{{ r }}</p>
      <div class="flex gap-2">
        <UButton label="Import" icon="i-lucide-download" :loading="busy === 'import'" :disabled="!anything" @click="run" />
        <UButton label="Cancel" color="neutral" variant="ghost" @click="preview = null" />
      </div>
    </div>

    <div v-if="report" class="text-sm flex flex-col gap-1" data-foreign-report>
      <p>
        From {{ report.source }}: {{ plural(report.facts, "fact") }}, {{ plural(report.notes, "note") }}, {{ plural(report.skills, "skill") }} and {{ plural(report.tasks, "task") }} added, {{ plural(report.files, "file") }} copied.
        <template v-if="report.persona"> Its personality is in your instructions.</template>
        <template v-if="report.name"> {{ assistant }} is now called {{ report.name }}.</template>
      </p>
      <p v-for="n in report.notesForYou" :key="n" class="text-muted">{{ n }}</p>
    </div>
  </UPageCard>
</template>
