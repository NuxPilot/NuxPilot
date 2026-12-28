<script setup lang="ts">
import type { IndexStats } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

const assistant = useAssistantName();

interface Entry { name: string; path: string; size: number; mtime: number; dir: boolean }

const props = defineProps<{ userId: string }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();

const base = computed(() => `/agents/hub/${encodeURIComponent(props.userId)}/files`);
const url = (path: string) => `${base.value}?path=${encodeURIComponent(path)}`;
const cwd = ref("/workspace");
const entries = ref<Entry[]>([]);
const loading = ref(false);
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
const dragging = ref(false);

const crumbs = computed(() => {
  const parts = cwd.value.split("/").filter(Boolean);
  return parts.map((name, i) => {
    const path = `/${parts.slice(0, i + 1).join("/")}`;
    return { label: i === 0 ? "Workspace" : name, icon: i === 0 ? "i-lucide-hard-drive" : undefined, onClick: () => openDir(path) };
  });
});

const route = useRoute();
const router = useRouter();
const inAddress = (path: string) => ({ path: "/files", query: path === "/workspace" ? {} : { dir: path } });
/** The folder is in the address (/files?dir=…), so a reload, Back and links find it again. */
const dirInAddress = () => (typeof route.query.dir === "string" && route.query.dir.startsWith("/workspace") ? route.query.dir : "/workspace");
const openDir = (path: string) => router.push(inAddress(path));
watch(() => route.query.dir, () => {
  if (route.path === "/files" && dirInAddress() !== cwd.value) void load(dirInAddress());
});

async function newFolder() {
  const name = (await dialogs.prompt({ title: "New folder", label: "Name", confirmLabel: "Create" }))?.trim();
  if (!name) return;
  if (/[\\/]/.test(name) || /^\.+$/.test(name)) return void dialogs.fail("That name can't be used", "A folder name can't contain a slash or be only dots.");
  try {
    await $fetch(url(`${cwd.value}/${name}`), { method: "POST" });
    await load();
  } catch (e) {
    dialogs.fail("Could not make the folder", errorText(e));
  }
}

async function load(path = cwd.value) {
  loading.value = true;
  try {
    const r = await $fetch<{ path: string; entries: Entry[] }>(url(path));
    cwd.value = r.path;
    entries.value = r.entries;
  } catch (e) {
    dialogs.fail("Could not open the folder", errorText(e));
    if (path !== cwd.value) void router.replace(inAddress(cwd.value));
  } finally {
    loading.value = false;
  }
}

async function upload(files: FileList | File[] | null | undefined) {
  const list = Array.from(files ?? []);
  if (!list.length) return;
  uploading.value = true;
  try {
    for (const f of list) {
      if (f.size > 25 * 1024 * 1024) throw new Error(`${f.name} is larger than 25 MB`);
      await $fetch(url(`${cwd.value}/${f.name}`), { method: "PUT", body: f, headers: { "content-type": "application/octet-stream" } });
    }
    dialogs.ok(list.length === 1 ? `Uploaded ${list[0]!.name}` : `Uploaded ${list.length} files`);
    await load();
  } catch (e) {
    dialogs.fail("Upload failed", errorText(e));
  } finally {
    uploading.value = false;
    if (fileInput.value) fileInput.value.value = "";
  }
}

function onDrop(e: DragEvent) {
  dragging.value = false;
  void upload(e.dataTransfer?.files);
}

async function remove(e: Entry) {
  const ok = await dialogs.confirm({
    title: `Delete ${e.name}?`,
    description: e.dir ? "The folder and everything in it are deleted for good." : "The file is deleted for good.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  await $fetch(url(e.path), { method: "DELETE" });
  loadStats();
  await load();
}

/** Markdown opens as a page to read, up to the size the engine converts. Export still downloads it. */
const readable = (e: Entry) => /\.(md|markdown)$/i.test(e.name) && e.size <= 2 * 1024 * 1024;
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);
const icon = (e: Entry) => {
  if (e.dir) return "i-lucide-folder";
  const ext = e.name.split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) return "i-lucide-image";
  if (["pdf"].includes(ext)) return "i-lucide-file-text";
  if (["xlsx", "xls", "csv", "ods"].includes(ext)) return "i-lucide-file-spreadsheet";
  if (["md", "txt", "docx", "odt"].includes(ext)) return "i-lucide-file-text";
  if (["js", "ts", "py", "json", "html", "css", "sh"].includes(ext)) return "i-lucide-file-code";
  return "i-lucide-file";
};

// ---- Search inside files --------------------------------------------------------------------

const query = ref("");
const hits = ref<{ path: string; snippet: string }[] | null>(null);
const searching = ref(false);

async function search() {
  if (!query.value.trim()) {
    hits.value = null;
    return;
  }
  searching.value = true;
  try {
    hits.value = await hub.searchFiles(query.value);
  } catch (e) {
    dialogs.fail("Search failed", errorText(e));
  } finally {
    searching.value = false;
  }
}

function openHit(path: string) {
  hits.value = null;
  query.value = "";
  void openDir(path.slice(0, path.lastIndexOf("/")) || "/workspace");
}

// ---- Index status ---------------------------------------------------------------------------

const stats = ref<IndexStats | null>(null);
const reindexing = ref(false);

function loadStats() {
  void hub.indexStats().then((s) => (stats.value = s)).catch(() => {});
}

async function reindex() {
  reindexing.value = true;
  try {
    const r = await hub.reindexDocuments();
    stats.value = r;
    dialogs.ok("Search index updated", `${r.changed} changed, ${r.removed} removed`);
  } catch (e) {
    dialogs.fail("Reindex failed", errorText(e));
  } finally {
    reindexing.value = false;
  }
}

onMounted(() => {
  void load(dirInAddress());
  loadStats();
});
</script>

<template>
  <UDashboardPanel id="files">
    <template #header>
      <UDashboardNavbar title="Files">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <input ref="fileInput" type="file" multiple hidden @change="upload(($event.target as HTMLInputElement).files)" />
          <UButton icon="i-lucide-folder-plus" label="New folder" color="neutral" variant="outline" @click="newFolder" />
          <UButton icon="i-lucide-upload" label="Upload" :loading="uploading" @click="fileInput?.click()" />
        </template>
      </UDashboardNavbar>
      <UDashboardToolbar>
        <form class="flex items-center gap-2 w-full max-w-xl" @submit.prevent="search">
          <UInput v-model="query" icon="i-lucide-search" placeholder="Search inside files" class="flex-1" :loading="searching" />
          <UButton v-if="hits" label="Clear" color="neutral" variant="ghost" @click="hits = null; query = ''" />
        </form>
      </UDashboardToolbar>
    </template>

    <template #body>
      <p v-if="!hits" class="text-sm text-muted mb-3">
        Files you upload and files {{ assistant }} writes, shared by every chat and messaging app. {{ assistant }} can search and read them,
        PDFs and Office documents included.
      </p>
      <div v-if="hits" class="flex flex-col gap-2">
        <p class="text-sm text-muted">{{ hits.length ? `${hits.length} matching file${hits.length === 1 ? "" : "s"}` : "No matches." }}</p>
        <UCard v-for="h in hits" :key="h.path" variant="subtle" :ui="{ body: 'p-3 sm:p-3' }">
          <button type="button" class="flex items-center gap-2 text-sm font-medium text-primary hover:underline" @click="openHit(h.path)">
            <UIcon name="i-lucide-file-text" class="size-4" />{{ h.path }}
          </button>
          <p class="mt-1 text-sm text-muted whitespace-pre-wrap">
            <template v-for="(part, i) in h.snippet.split(/[«»]/)" :key="i"><mark v-if="i % 2" class="bg-primary/15 text-highlighted rounded px-0.5">{{ part }}</mark><template v-else>{{ part }}</template></template>
          </p>
        </UCard>
      </div>

      <template v-else>
        <UBreadcrumb :items="crumbs" :ui="{ link: 'cursor-pointer' }" />
        <div
          class="rounded-lg border border-default divide-y divide-default"
          :class="dragging && 'ring-2 ring-primary ring-offset-2 ring-offset-default'"
          @dragover.prevent="dragging = true"
          @dragleave="dragging = false"
          @drop.prevent="onDrop"
        >
          <div v-for="e in entries" :key="e.path" class="group flex items-center gap-3 px-3 py-2 hover:bg-elevated/50">
            <UIcon :name="icon(e)" class="size-5 shrink-0" :class="e.dir ? 'text-primary' : 'text-muted'" />
            <button v-if="e.dir" type="button" class="flex-1 min-w-0 text-left truncate text-sm font-medium" @click="openDir(e.path)">{{ e.name }}</button>
            <a v-else-if="readable(e)" :href="readPageUrl(userId, e.path)" target="_blank" rel="noopener" class="flex-1 min-w-0 truncate text-sm">{{ e.name }}</a>
            <a v-else :href="url(e.path)" class="flex-1 min-w-0 truncate text-sm">{{ e.name }}</a>
            <span class="text-xs text-muted w-20 text-right hidden sm:block">{{ e.dir ? "" : size(e.size) }}</span>
            <span class="text-xs text-muted w-40 text-right hidden md:block">{{ e.mtime ? dateTime(e.mtime) : "" }}</span>
            <!-- Every row keeps this space, so sizes and dates line up. -->
            <span class="w-7 shrink-0 flex justify-center" :class="e.dir && 'max-sm:hidden'">
              <ExportMenu
                v-if="!e.dir && /\.(md|markdown|txt)$/i.test(e.name)"
                :user-id="userId"
                kind="file"
                :target="e.path"
                label=""
                :button="{ size: 'sm', 'aria-label': `Export ${e.name}`, class: 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100' }"
              />
            </span>
            <IconButton icon="i-lucide-trash-2" size="sm" color="neutral" variant="ghost" tip="Delete" class="opacity-0 group-hover:opacity-100" @click="remove(e)" />
          </div>
          <div v-if="!entries.length && !loading" class="flex flex-col items-center gap-2 py-12 text-center">
            <UIcon name="i-lucide-folder-open" class="size-8 text-dimmed" />
            <p class="text-sm text-muted">This folder is empty. Drop files here or use Upload.</p>
          </div>
        </div>
      </template>
    </template>

    <template #footer>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 sm:px-6 py-3 border-t border-default text-xs text-muted">
        <span class="flex items-center gap-1.5">
          <UIcon name="i-lucide-database-zap" class="size-4" />
          <template v-if="stats">
            {{ stats.indexed }} files searchable<template v-if="stats.skipped"> · {{ stats.skipped }} not indexed</template>
            <template v-if="stats.meaning?.enabled">
              · <template v-if="stats.meaning.pending">preparing search by meaning ({{ stats.meaning.pending }} pieces left)</template>
              <template v-else>search by meaning ready</template>
            </template>
          </template>
          <template v-else>Search index…</template>
        </span>
        <span class="hidden lg:inline">Chats search these with <code>search_files</code>: text, Markdown, code, PDFs and Office documents.</span>
        <UPopover v-if="stats?.problems.length">
          <UButton :label="`${stats.problems.length} failed`" icon="i-lucide-triangle-alert" size="xs" color="warning" variant="soft" />
          <template #content>
            <ul class="p-3 text-xs max-w-sm flex flex-col gap-1">
              <li v-for="p in stats.problems" :key="p.path"><code>{{ p.path }}</code>: {{ p.status }}</li>
            </ul>
          </template>
        </UPopover>
        <UButton label="Reindex now" icon="i-lucide-refresh-cw" size="xs" color="neutral" variant="outline" class="ml-auto" :loading="reindexing" @click="reindex" />
      </div>
    </template>
  </UDashboardPanel>
</template>
