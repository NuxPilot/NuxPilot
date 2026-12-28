<script setup lang="ts">
import { useHub } from "~/composables/useHub";
import { lineDiff } from "~/utils/line-diff";

/**
 * Learned page → Memory changes: every version of "About you" and the assistant's notes, newest
 * first, as what was added and removed. Any version can be restored (which adds a new version,
 * so a restore can be undone too).
 */
const props = defineProps<{ userId: string }>();
const assistant = useAssistantName();
const dialogs = useDialogs();
const { chats } = useHub(props.userId);

interface Version { id: string; label: string; actor: string; chatId: string | null; at: number; content: string; previous: string | null }
const { data, refresh, status } = useFetch<{ versions: Version[] }>("/api/settings/memory/history", { server: false, lazy: true, default: () => ({ versions: [] }) });
const versions = computed(() => data.value?.versions ?? []);
const latest = computed(() => {
  const seen = new Set<string>();
  return new Set(versions.value.filter((v) => !seen.has(v.label) && seen.add(v.label)).map((v) => v.id));
});

const BLOCK: Record<string, string> = { memory: "About you", notes: "Notes" };
const block = (label: string) => (label === "notes" ? `${assistant.value}'s notes` : (BLOCK[label] ?? label));

function who(v: Version) {
  if (v.previous === null && !v.content) return "Before the first change";
  if (v.actor === "owner") return "You edited it";
  if (v.actor === "restore") return "You restored an earlier version";
  if (v.chatId === "review") return `${assistant.value}, after you approved a review suggestion`;
  if (v.chatId === "import") return "Restored from a backup";
  const chat = v.chatId ? chats.value.find((c) => c.id === v.chatId) : null;
  return chat ? `${assistant.value}, in “${chat.title}”` : assistant.value;
}

const changes = (v: Version) => {
  if (v.previous === null) return null; // the first version we have: nothing to compare with
  return lineDiff(v.previous, v.content).filter((l) => l.kind !== "same");
};
const open = ref<string | null>(null);
const busy = ref("");

async function restore(v: Version) {
  const ok = await dialogs.confirm({
    title: `Restore this version of ${block(v.label)}?`,
    description: `${block(v.label)} goes back to how it was on ${dateTime(v.at)}. This is added as a new change, so you can undo it here too.`,
    confirmLabel: "Restore",
  });
  if (!ok) return;
  busy.value = v.id;
  try {
    const r = await $fetch<{ changed: boolean }>(`/api/settings/memory/history/${v.id}/restore`, { method: "POST" });
    dialogs.ok(r.changed ? "Restored" : "Already the same", r.changed ? "New chats use it right away; open chats after their history is compacted or cleared." : undefined);
    await refresh();
  } catch (e) {
    dialogs.fail("Could not restore", errorText(e));
  } finally {
    busy.value = "";
  }
}
defineExpose({ refresh });
</script>

<template>
  <div id="memory" class="pt-4 scroll-mt-20">
    <h2 class="font-semibold text-highlighted">Memory changes</h2>
    <p class="text-sm text-muted">
      Every change to what {{ assistant }} remembers about you and to its own notes. Edit them under
      <ULink to="/settings/memory" class="text-primary">Settings → Personalise</ULink>.
    </p>
  </div>
  <p v-if="status !== 'pending' && !versions.length" class="text-sm text-muted">No changes yet.</p>
  <div v-for="v in versions" :key="v.id" class="text-sm flex items-start gap-3" :data-version="v.id">
    <UBadge :label="block(v.label)" color="neutral" variant="subtle" size="sm" class="mt-0.5 shrink-0" />
    <div class="min-w-0 flex-1 flex flex-col gap-1">
      <p class="text-xs text-muted">
        {{ dateTime(v.at) }} · {{ who(v) }}
        <UBadge v-if="latest.has(v.id)" label="Current" color="success" variant="subtle" size="sm" class="ml-1" />
      </p>
      <template v-if="changes(v)">
        <ul class="font-mono text-xs flex flex-col gap-0.5">
          <li v-for="(l, i) in changes(v)!.slice(0, open === v.id ? undefined : 6)" :key="i" :class="l.kind === 'add' ? 'text-success' : 'text-error line-through'" class="break-words">
            <span class="sr-only">{{ l.kind === "add" ? "Added:" : "Removed:" }}</span>{{ l.kind === "add" ? "+ " : "− " }}{{ l.text }}
          </li>
          <li v-if="!changes(v)!.length" class="text-muted">Only spacing changed.</li>
        </ul>
        <button v-if="changes(v)!.length > 6" type="button" class="text-xs text-muted hover:text-default self-start" @click="open = open === v.id ? null : v.id">
          {{ open === v.id ? "Show less" : `Show all ${changes(v)!.length} changes` }}
        </button>
      </template>
      <p v-else class="text-xs text-muted">{{ v.content.trim() ? `The earliest version kept (${plural(v.content.split("\n").filter((l) => l.trim()).length, "line")}).` : "Empty." }}</p>
    </div>
    <UButton
      v-if="!latest.has(v.id)"
      label="Restore"
      icon="i-lucide-history"
      size="xs"
      color="neutral"
      variant="ghost"
      :loading="busy === v.id"
      :aria-label="`Restore ${block(v.label)} to this version`"
      @click="restore(v)"
    />
  </div>
</template>
