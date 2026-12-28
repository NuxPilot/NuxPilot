<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { ChatSummary, ProjectSummary } from "@nuxpilot/engine/web-types";
import { useChatMenu } from "~/composables/useChatMenu";
import { useHub } from "~/composables/useHub";

const props = defineProps<{ userId: string; collapsed?: boolean }>();
const route = useRoute();
const hub = useHub(props.userId);
const { chats, projects, createChat, createProject, deleteProject } = hub;
const dialogs = useDialogs();
const activeId = computed(() => (route.path.startsWith("/chat/") ? String((route.params as { id?: string }).id ?? "") : ""));
const activeProjectId = computed(() => (route.path.startsWith("/projects/") ? String((route.params as { id?: string }).id ?? "") : ""));

const byRecent = (a: ChatSummary, b: ChatSummary) => b.updatedAt - a.updatedAt;
const live = computed(() => chats.value.filter((c) => !c.main && !c.archivedAt).sort(byRecent));
// Chats outside any project, under the main chat.
const loose = computed(() => {
  const main = chats.value.find((c) => c.main);
  const rest = live.value.filter((c) => !c.projectId);
  return main ? [main, ...rest] : rest;
});
const inProject = (p: ProjectSummary) => live.value.filter((c) => c.projectId === p.id);
const archived = computed(() => chats.value.filter((c) => !c.main && c.archivedAt).sort(byRecent));

// ---- Open/closed state: projects remember it per browser; Archived opens for an archived chat.
const OPEN_KEY = "nuxpilot:open-projects";
const openProjects = ref(new Set<string>(JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]") as string[]));
function setOpen(id: string, open: boolean) {
  const next = new Set(openProjects.value);
  if (open) next.add(id);
  else next.delete(id);
  openProjects.value = next;
  localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
}
const showArchived = ref(false);
watch(
  [activeId, chats, activeProjectId],
  () => {
    const current = chats.value.find((c) => c.id === activeId.value);
    if (current?.archivedAt) showArchived.value = true;
    else if (current?.projectId && !openProjects.value.has(current.projectId)) setOpen(current.projectId, true);
    if (activeProjectId.value && !openProjects.value.has(activeProjectId.value)) setOpen(activeProjectId.value, true);
  },
  { immediate: true },
);

const { chatMenu } = useChatMenu(hub, (projectId) => setOpen(projectId, true));

// ---- Actions ------------------------------------------------------------------------------------

async function newChat(projectId?: string) {
  try {
    const c = await createChat(undefined, projectId);
    await navigateTo(`/chat/${c.id}`);
  } catch (e) {
    dialogs.fail("Could not create a chat", errorText(e));
  }
}

async function newProject() {
  const name = await dialogs.prompt({ title: "New project", label: "Name", confirmLabel: "Create" });
  if (!name) return;
  try {
    const p = await createProject({ name });
    setOpen(p.id, true);
    await navigateTo(`/projects/${p.id}`);
  } catch (e) {
    dialogs.fail("Could not create the project", errorText(e));
  }
}

async function removeProject(p: ProjectSummary) {
  const ok = await dialogs.confirm({
    title: `Delete the project “${p.name}”?`,
    description: `Its chats and research stay, outside any project. Its files stay in ${p.folder}.`,
    confirmLabel: "Delete project",
    danger: true,
  });
  if (!ok) return;
  try {
    await deleteProject(p.id);
  } catch (e) {
    dialogs.fail("Could not delete the project", errorText(e));
    return;
  }
  if (activeProjectId.value === p.id) await navigateTo("/chat/main");
}

const projectMenu = (p: ProjectSummary): DropdownMenuItem[][] => [
  [
    { label: "New chat in project", icon: "i-lucide-square-pen", onSelect: () => newChat(p.id) },
    { label: "Open project", icon: "i-lucide-folder-open", onSelect: () => navigateTo(`/projects/${p.id}`) },
  ],
  [{ label: "Delete project", icon: "i-lucide-trash-2", color: "error", onSelect: () => removeProject(p) }],
];
</script>

<template>
  <div class="flex flex-col gap-1 min-h-0 flex-1">
    <UButton
      icon="i-lucide-square-pen"
      :label="collapsed ? undefined : 'New chat'"
      :square="collapsed"
      block
      variant="soft"
      class="mb-2"
      @click="newChat()"
    />

    <nav aria-label="Chats" class="flex flex-col gap-0.5 overflow-y-auto -mx-1 px-1">
      <!-- Projects -->
      <div v-if="!collapsed" class="flex items-center justify-between px-2 pt-1 pb-1">
        <p class="text-xs font-medium text-muted">Projects</p>
        <UTooltip text="New project">
          <IconButton icon="i-lucide-plus" size="xs" color="neutral" variant="ghost" tip="New project" class="-my-1" @click="newProject" />
        </UTooltip>
      </div>
      <div v-for="p in projects" :key="p.id" class="flex flex-col gap-0.5">
        <UContextMenu :items="projectMenu(p)">
          <div
            class="group relative flex items-center rounded-md hover:bg-elevated/70"
            :class="activeProjectId === p.id && 'bg-elevated'"
            :data-project-id="p.id"
          >
            <UTooltip :text="p.name" :disabled="!collapsed" :content="{ side: 'right' }">
              <NuxtLink :to="`/projects/${p.id}`" class="flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-sm">
                <UIcon :name="openProjects.has(p.id) && !collapsed ? 'i-lucide-folder-open' : 'i-lucide-folder'" class="size-4 shrink-0 text-dimmed" />
                <span v-if="!collapsed" class="flex-1 min-w-0 truncate" :class="activeProjectId === p.id ? 'font-medium text-highlighted' : 'text-default'">{{ p.name }}</span>
              </NuxtLink>
            </UTooltip>
            <template v-if="!collapsed">
              <IconButton
                :icon="openProjects.has(p.id) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
                size="xs"
                color="neutral"
                variant="ghost"
                :tip="openProjects.has(p.id) ? `Hide chats in ${p.name}` : `Show chats in ${p.name}`"
                :aria-expanded="openProjects.has(p.id)"
                class="mr-7"
                @click="setOpen(p.id, !openProjects.has(p.id))"
              />
              <UDropdownMenu :items="projectMenu(p)" :content="{ align: 'end' }">
                <IconButton
                  icon="i-lucide-ellipsis"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  tip="Project actions"
                  class="absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
                  :class="activeProjectId === p.id && 'opacity-100'"
                />
              </UDropdownMenu>
            </template>
          </div>
        </UContextMenu>
        <div v-if="!collapsed && openProjects.has(p.id)" class="flex flex-col gap-0.5 pl-4">
          <ChatListRow v-for="c in inProject(p)" :key="c.id" :chat="c" :active="c.id === activeId" :menu="chatMenu(c)" />
          <button
            v-if="!inProject(p).length"
            type="button"
            class="text-left px-2 py-1 text-xs text-muted hover:text-default"
            @click="newChat(p.id)"
          >
            No chats yet. Start one
          </button>
        </div>
      </div>

      <!-- Chats outside projects -->
      <p v-if="!collapsed" class="px-2 pt-3 pb-1 text-xs font-medium text-muted">Chats</p>
      <ChatListRow v-for="c in loose" :key="c.id" :chat="c" :active="c.id === activeId" :collapsed="collapsed" :menu="chatMenu(c)" />

      <template v-if="!collapsed && archived.length">
        <button
          type="button"
          class="mt-3 flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-muted hover:text-default rounded-md"
          :aria-expanded="showArchived"
          @click="showArchived = !showArchived"
        >
          <UIcon :name="showArchived ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
          Archived
          <span class="text-dimmed">{{ archived.length }}</span>
        </button>
        <template v-if="showArchived">
          <ChatListRow v-for="c in archived" :key="c.id" :chat="c" :active="c.id === activeId" :menu="chatMenu(c)" />
        </template>
      </template>
    </nav>
  </div>
</template>
