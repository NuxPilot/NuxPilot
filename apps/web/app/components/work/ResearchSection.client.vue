<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import type { ResearchView } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

/**
 * Research jobs: start one, watch progress, open the report. On the Tasks page it lists every job
 * and lets you pick a project; on a project page (`projectId`) it lists and starts that project's.
 */
const props = defineProps<{ userId: string; projectId?: string }>();
const assistant = useAssistantName();
const hub = useHub(props.userId);
const dialogs = useDialogs();

const all = ref<ResearchView[]>([]);
const loaded = ref(false);
const busy = ref(false);
const NONE = "none";
const form = reactive({ open: false, question: "", deliverTo: "auto", projectId: props.projectId ?? NONE });

const projectName = (id: string | null) => (id ? hub.projects.value.find((p) => p.id === id)?.name ?? null : null);
const projectItems = computed(() => [{ label: "No project", value: NONE }, ...hub.projects.value.map((p) => ({ label: p.name, value: p.id }))]);
const research = computed(() => (props.projectId ? all.value.filter((r) => r.projectId === props.projectId) : all.value));

async function load() {
  try {
    all.value = await hub.listResearch();
  } catch (e) {
    dialogs.fail("Could not load research", errorText(e));
  } finally {
    loaded.value = true;
  }
}
onMounted(load);
// A finished job posts its summary to Main, so the hub's state moves: refresh then.
watch(hub.chats, () => void load());
// Progress is not broadcast: poll while a job runs.
const poll = setInterval(() => {
  if (all.value.some((r) => r.status === "running")) void load();
}, 5000);
onBeforeUnmount(() => clearInterval(poll));

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/workspace";

async function start() {
  busy.value = true;
  try {
    const pid = form.projectId === NONE ? null : form.projectId;
    const r = await hub.startResearch(form.question, form.deliverTo, pid);
    dialogs.ok("Research started", `It usually takes 5 to 20 minutes. The summary arrives in Main; the report is saved in ${r.folder}.`);
    Object.assign(form, { open: false, question: "" });
    await load();
  } catch (e) {
    dialogs.fail("Could not start", errorText(e));
  } finally {
    busy.value = false;
  }
}

async function stop(r: ResearchView) {
  const ok = await dialogs.confirm({ title: "Stop this research?", description: "What it has found so far is discarded.", confirmLabel: "Stop", danger: true });
  if (!ok) return;
  await hub.stopResearch(r.id);
  await load();
}

/** Ask the same question again, in place of the failed job. */
async function retry(r: ResearchView) {
  try {
    await hub.startResearch(r.question, r.deliverTo, r.projectId);
    await hub.deleteResearch(r.id);
  } catch (e) {
    dialogs.fail("Could not start", errorText(e));
  }
  await load();
}

async function remove(r: ResearchView) {
  await hub.deleteResearch(r.id);
  await load();
}

const BADGE: Record<ResearchView["status"], { label: string; color: "info" | "success" | "error" | "neutral" }> = {
  running: { label: "Running", color: "info" },
  done: { label: "Done", color: "success" },
  error: { label: "Failed", color: "error" },
  stopped: { label: "Stopped", color: "neutral" },
};
</script>

<template>
  <section class="flex flex-col gap-4">
    <div class="flex items-center justify-between gap-4">
      <div>
        <h2 class="font-semibold text-highlighted">Research</h2>
        <p class="text-sm text-muted">
          <template v-if="projectId">Reports for this project are saved in its folder, and {{ assistant }} follows the project's instructions.</template>
          <template v-else>Deep research in the background: {{ assistant }} plans, reads many sources and writes a cited report. You can also just ask in a chat.</template>
        </p>
      </div>
      <UButton icon="i-lucide-telescope" label="Research" color="neutral" variant="outline" @click="form.open = !form.open" />
    </div>

    <UPageCard v-if="form.open" variant="subtle">
      <form class="flex flex-col gap-3" @submit.prevent="start">
        <UFormField label="Question" help="Include the scope, timeframe or angle you care about.">
          <UTextarea v-model="form.question" :rows="3" autoresize placeholder="What will a heat pump cost to run in the UK in 2027 compared with a gas boiler?" class="w-full" />
        </UFormField>
        <div class="flex flex-wrap gap-4">
          <UFormField v-if="!projectId && hub.projects.value.length" label="Project" help="The report is saved in its folder.">
            <USelect v-model="form.projectId" :items="projectItems" class="w-56" />
          </UFormField>
          <UFormField label="Also send the summary to">
            <USelect v-model="form.deliverTo" :items="DELIVER_OPTIONS" class="w-56" />
          </UFormField>
        </div>
        <div class="flex gap-2">
          <UButton type="submit" label="Start research" :loading="busy" :disabled="form.question.trim().length < 10" />
          <UButton label="Cancel" color="neutral" variant="ghost" @click="form.open = false" />
        </div>
      </form>
    </UPageCard>

    <p v-if="loaded && !research.length && !form.open" class="text-sm text-muted">No research yet.</p>

    <UPageCard v-for="r in research" :key="r.id" variant="subtle">
      <div class="flex items-start gap-3">
        <UIcon name="i-lucide-telescope" class="size-5 text-muted mt-0.5" />
        <div class="flex-1 min-w-0">
          <p class="font-medium text-highlighted">{{ r.title ?? r.question }}</p>
          <p class="text-xs text-muted">
            {{ dateTime(r.createdAt) }}
            <template v-if="r.stage"> · {{ r.stage }}</template>
            <template v-if="r.sources !== null"> · {{ r.sources }} sources</template>
            <template v-if="!projectId && projectName(r.projectId)">
              ·
              <ULink :to="`/projects/${r.projectId}`" class="hover:text-default">{{ projectName(r.projectId) }}</ULink>
            </template>
          </p>
          <p v-if="r.summary" class="text-sm mt-2">{{ r.summary }}</p>
          <p v-if="r.error" class="text-sm text-error mt-2">{{ r.error }}</p>
          <div v-if="r.path" class="flex items-center gap-3 mt-2 text-sm">
            <ULink :to="readPageUrl(userId, r.path)" external target="_blank" class="text-primary">Open report</ULink>
            <ULink :to="`/files?dir=${encodeURIComponent(folderOf(r.path))}`" class="text-muted hover:text-default">Show in Files</ULink>
          </div>
        </div>
        <ExportMenu v-if="r.path && r.status === 'done'" :user-id="userId" kind="file" :target="r.path" :button="{ size: 'sm' }" />
        <UBadge :label="BADGE[r.status].label" :color="BADGE[r.status].color" variant="subtle" size="sm" />
        <UButton v-if="r.status === 'running'" label="Stop" size="sm" color="neutral" variant="ghost" @click="stop(r)" />
        <UButton v-if="r.status === 'error'" label="Try again" icon="i-lucide-rotate-ccw" size="sm" color="neutral" variant="ghost" loading-auto @click="retry(r)" />
        <IconButton v-if="r.status !== 'running'" icon="i-lucide-x" size="sm" color="neutral" variant="ghost" tip="Remove from list" @click="remove(r)" />
      </div>
    </UPageCard>
  </section>
</template>
