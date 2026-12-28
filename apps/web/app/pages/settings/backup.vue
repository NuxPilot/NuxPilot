<script setup lang="ts">
import ForeignImport from "~/components/settings/ForeignImport.client.vue";

definePageMeta({ title: "Backup" });
interface ImportReport {
  settings?: string[];
  chats: number;
  messages: number;
  projects?: number;
  files: number;
  filesSkipped: number;
  skills: number;
  tasks: number;
  rules: number;
  memory: string[];
  notes: string[];
}

const dialogs = useDialogs();
const appVersion = String(useRuntimeConfig().public.appVersion ?? "");
const { me } = useMe();
const base = computed(() => (me.value?.user ? `/agents/hub/${encodeURIComponent(me.value.user.id)}` : null));
const exporting = ref(false);
const importing = ref(false);
const report = ref<ImportReport | null>(null);
const input = ref<HTMLInputElement | null>(null);

/** "Reading chats: 10 of 36", while an export or import runs. */
const progress = ref("");

/**
 * One request of an export or import. The work is split over many small requests (the engine
 * can't open every chat in one), and each can be repeated safely, so a hiccup is tried again.
 */
async function step(url: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, init).catch((e: unknown) => {
      if (attempt >= 4) throw e;
      return null;
    });
    if (res?.ok) return res;
    if (res && (res.status < 500 || attempt >= 4)) {
      throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `The request failed (${res.status})`);
    }
    await new Promise((r) => setTimeout(r, attempt * 1500));
  }
}

/** Fetch the zip and save it, so an error shows here instead of as a broken download. */
async function download() {
  if (!base.value) return;
  exporting.value = true;
  try {
    for (;;) {
      const { ready, total } = (await (await step(`${base.value}/export?prepare=1`)).json()) as { ready: number; total: number };
      progress.value = `Reading chats: ${ready} of ${total}`;
      if (ready >= total) break;
    }
    progress.value = "Making the zip";
    const res = await step(`${base.value}/export`);
    const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "assistant-export.zip";
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (e) {
    dialogs.fail("Could not export", errorText(e));
  } finally {
    exporting.value = false;
    progress.value = "";
  }
}

async function upload(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = "";
  if (!file || !base.value) return;
  const ok = await dialogs.confirm({
    title: `Import ${file.name}?`,
    description: "It is merged in: nothing here is deleted, and where both have something, what is here stays.",
    confirmLabel: "Import",
  });
  if (!ok) return;
  importing.value = true;
  report.value = null;
  try {
    progress.value = "Reading the zip";
    const { splitBackup } = await import("~/utils/backup-zip");
    const parts = splitBackup(new Uint8Array(await file.arrayBuffer()));
    const send = (body: Uint8Array<ArrayBuffer>, query = "") => step(`${base.value}/import${query}`, { method: "POST", body, headers: { "content-type": "application/zip" } });
    const start = await send(parts.core(), "?steps=1");
    const { job, total } = (await start.json()) as { job: string; total: number };
    let done: ImportReport | null = null;
    while (!done) {
      const r = (await (await step(`${base.value}/import?job=${job}`, { method: "POST" })).json()) as { left: number; report?: ImportReport };
      progress.value = `Importing chats: ${total - r.left} of ${total}`;
      done = r.report ?? null;
    }
    for (let i = 0; i < parts.batches; i++) {
      progress.value = `Importing files: part ${i + 1} of ${parts.batches}`;
      const r = (await (await send(parts.batch(i))).json()) as ImportReport;
      done.files += r.files;
      done.filesSkipped += r.filesSkipped;
    }
    report.value = done;
    dialogs.ok("Imported");
  } catch (e) {
    dialogs.fail("Could not import", errorText(e));
  } finally {
    importing.value = false;
    progress.value = "";
  }
}
</script>

<template>
  <UPageCard
    title="Export"
    description="Download everything your assistant knows and has made: your settings, memory and instructions, learned rules, tasks, skills, chats and workspace files. API keys, secrets, channel tokens and connector logins are never included."
    variant="subtle"
  >
    <UButton icon="i-lucide-download" label="Download export" :loading="exporting" :disabled="importing" class="self-start" @click="download" />
    <p v-if="exporting && progress" class="text-sm text-muted" role="status">{{ progress }}</p>
  </UPageCard>

  <UPageCard
    title="Import"
    description="Restore an export here or on a new instance. It merges: nothing is deleted, existing chats, files and skills are kept, and a memory block that differs is saved as a file for you to compare."
    variant="subtle"
  >
    <input ref="input" type="file" accept=".zip,application/zip" class="hidden" @change="upload" />
    <UButton icon="i-lucide-upload" label="Import a zip" color="neutral" variant="outline" :loading="importing" :disabled="exporting" class="self-start" @click="input?.click()" />
    <p v-if="importing && progress" class="text-sm text-muted" role="status">{{ progress }}</p>
    <div v-if="report" class="text-sm flex flex-col gap-1">
      <p>
        Added {{ report.projects ?? 0 }} projects, {{ report.chats }} chats ({{ report.messages }} messages), {{ report.files }} files, {{ report.skills }} skills,
        {{ report.tasks }} tasks and {{ report.rules }} rules.
        <template v-if="report.filesSkipped"> {{ report.filesSkipped }} files were already here and kept.</template>
      </p>
      <p v-if="report.settings?.length" class="text-muted">Settings: {{ report.settings.join(", ") }}</p>
      <p v-for="m in report.memory" :key="m" class="text-muted">Memory: {{ m }}</p>
      <p v-for="n in report.notes" :key="n" class="text-muted">{{ n }}</p>
    </div>
  </UPageCard>

  <ClientOnly>
    <ForeignImport v-if="me?.user" :user-id="me.user.id" />
  </ClientOnly>

  <UPageCard title="Version" variant="subtle" :description="`This instance runs version ${appVersion}. To update: export a backup, then run pnpm nuxpilot update in your NuxPilot folder. In Docker: git pull, then docker compose up -d --build.`" />
</template>
