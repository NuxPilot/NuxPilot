<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import { useHub } from "~/composables/useHub";

/** One project: its chats, research, instructions and folder. */
const props = defineProps<{ userId: string; projectId: string }>();
const assistant = useAssistantName();
const hub = useHub(props.userId);
const dialogs = useDialogs();

const project = computed(() => hub.projects.value.find((p) => p.id === props.projectId));
useHead({ title: () => project.value?.name || "Project" });
// A project deleted in another tab, or a stale link.
watch([hub.ready, project], () => {
  if (hub.ready.value && !project.value) void navigateTo("/chat/main", { replace: true });
});

const chats = computed(() =>
  hub.chats.value.filter((c) => c.projectId === props.projectId).sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || b.updatedAt - a.updatedAt),
);

// ---- Instructions -------------------------------------------------------------------------------

const MAX = 4000;
const instructions = ref("");
const saving = ref(false);
watch(
  () => project.value?.instructions,
  (v) => {
    if (v !== undefined) instructions.value = v;
  },
  { immediate: true },
);
const dirty = computed(() => project.value !== undefined && instructions.value.trim() !== project.value.instructions);

async function saveInstructions() {
  saving.value = true;
  try {
    await hub.updateProject(props.projectId, { instructions: instructions.value });
    dialogs.ok("Instructions saved", `${assistant.value} follows them in this project's chats from the next message.`);
  } catch (e) {
    dialogs.fail("Could not save", errorText(e));
  } finally {
    saving.value = false;
  }
}

// ---- Actions ------------------------------------------------------------------------------------

async function newChat() {
  try {
    const c = await hub.createChat(undefined, props.projectId);
    await navigateTo(`/chat/${c.id}`);
  } catch (e) {
    dialogs.fail("Could not create a chat", errorText(e));
  }
}

async function rename() {
  if (!project.value) return;
  const name = await dialogs.prompt({ title: "Rename project", label: "Name", value: project.value.name });
  if (!name) return;
  try {
    await hub.updateProject(props.projectId, { name });
  } catch (e) {
    dialogs.fail("Could not rename", errorText(e));
  }
}

async function remove() {
  const p = project.value;
  if (!p) return;
  const ok = await dialogs.confirm({
    title: `Delete the project “${p.name}”?`,
    description: `Its chats and research stay, outside any project. Its files stay in ${p.folder}.`,
    confirmLabel: "Delete project",
    danger: true,
  });
  if (!ok) return;
  try {
    await hub.deleteProject(p.id);
    await navigateTo("/chat/main");
  } catch (e) {
    dialogs.fail("Could not delete the project", errorText(e));
  }
}

const menu = computed<DropdownMenuItem[][]>(() => [
  [{ label: "Rename", icon: "i-lucide-pencil", onSelect: rename }],
  [{ label: "Delete project", icon: "i-lucide-trash-2", color: "error", onSelect: remove }],
]);
</script>

<template>
  <UDashboardPanel id="project">
    <template #header>
      <UDashboardNavbar :title="project?.name ?? 'Project'" :ui="{ title: 'truncate' }">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <ExportMenu :user-id="userId" kind="project" :target="projectId" />
          <UButton icon="i-lucide-square-pen" label="New chat" @click="newChat" />
          <UDropdownMenu :items="menu" :content="{ align: 'end' }">
            <IconButton icon="i-lucide-ellipsis" color="neutral" variant="ghost" tip="Project actions" />
          </UDropdownMenu>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div v-if="project" class="flex flex-col gap-8 max-w-3xl w-full mx-auto">
        <!-- Chats -->
        <section class="flex flex-col gap-3">
          <h2 class="font-semibold text-highlighted">Chats</h2>
          <p v-if="!chats.length" class="text-sm text-muted">
            No chats yet. Start one here, or move a chat in from its ⋯ menu in the sidebar.
          </p>
          <div v-else class="flex flex-col divide-y divide-default rounded-lg border border-default">
            <NuxtLink
              v-for="c in chats"
              :key="c.id"
              :to="`/chat/${c.id}`"
              class="flex items-center gap-3 px-4 py-3 hover:bg-elevated/50"
            >
              <IconTip :name="c.archivedAt ? 'i-lucide-archive' : 'i-lucide-message-square'" :tip="c.archivedAt ? 'Archived' : 'Chat'" class="size-4 text-dimmed shrink-0" />
              <span class="flex-1 min-w-0">
                <span class="block truncate text-sm font-medium text-highlighted">{{ c.title }}</span>
                <span v-if="c.preview" class="block truncate text-xs text-muted">{{ c.preview }}</span>
              </span>
              <UBadge v-if="c.archivedAt" label="Archived" color="neutral" variant="subtle" size="sm" />
              <span class="text-xs text-dimmed shrink-0">{{ shortDate(c.updatedAt) }}</span>
            </NuxtLink>
          </div>
        </section>

        <!-- Research -->
        <ResearchSection :user-id="userId" :project-id="projectId" />

        <!-- Instructions -->
        <section class="flex flex-col gap-3">
          <div>
            <h2 class="font-semibold text-highlighted">Instructions</h2>
            <p class="text-sm text-muted">{{ assistant }} follows these in every chat and research job in this project, on top of your custom instructions.</p>
          </div>
          <form class="flex flex-col gap-2" @submit.prevent="saveInstructions">
            <UTextarea
              v-model="instructions"
              :rows="4"
              autoresize
              :maxlength="MAX"
              placeholder="For example: This is my dissertation on urban heat islands. Prefer peer-reviewed sources and cite them."
              class="w-full"
              aria-label="Project instructions"
            />
            <div class="flex items-center gap-3">
              <UButton type="submit" label="Save instructions" :loading="saving" :disabled="!dirty" />
              <span class="text-xs text-dimmed">{{ instructions.length }} / {{ MAX }}</span>
            </div>
          </form>
        </section>

        <!-- Files -->
        <section class="flex flex-col gap-3">
          <div>
            <h2 class="font-semibold text-highlighted">Files</h2>
            <p class="text-sm text-muted">
              Research reports and files {{ assistant }} writes for this project go in
              <code class="text-xs">{{ project.folder }}</code>. Every chat can still read all your files. Export downloads the
              folder, the project's chats and a list of every source its research cited (JSON and BibTeX), as one zip.
            </p>
          </div>
          <UButton
            :to="`/files?dir=${encodeURIComponent(project.folder)}`"
            icon="i-lucide-folder-open"
            label="Open folder in Files"
            color="neutral"
            variant="outline"
            class="self-start"
          />
        </section>
      </div>
    </template>
  </UDashboardPanel>
</template>
