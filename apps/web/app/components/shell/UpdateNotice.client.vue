<script setup lang="ts">
/** A quiet "update available" note in the sidebar footer, when /api/version reports a newer release. */
defineProps<{ collapsed?: boolean }>();

interface VersionInfo { current: string; latest: string | null; newer: boolean; url?: string | null; notes?: string | null }

const info = ref<VersionInfo | null>(null);
const DISMISS_KEY = "nuxpilot-update-dismissed";
const dismissed = ref("");
watch(dismissed, (v) => localStorage.setItem(DISMISS_KEY, v));

onMounted(async () => {
  dismissed.value = localStorage.getItem(DISMISS_KEY) ?? "";
  try {
    info.value = await $fetch<VersionInfo>("/api/version");
  } catch {
    // Checking for updates is best effort.
  }
});

const show = computed(() => info.value?.newer && info.value.latest && dismissed.value !== info.value.latest);
const tip = computed(() =>
  info.value ? `Version ${info.value.latest} is out (you have ${info.value.current}). Update: pull, then pnpm run deploy.${info.value.notes ? `\n\n${info.value.notes}` : ""}` : "",
);
</script>

<template>
  <div v-if="show && info" class="flex items-center gap-1 rounded-md bg-primary/10 px-2 py-1.5 text-xs text-primary">
    <UTooltip :text="tip" :content="{ side: 'right' }">
      <component :is="info.url ? 'a' : 'span'" :href="info.url ?? undefined" target="_blank" rel="noopener" class="flex min-w-0 flex-1 items-center gap-1.5">
        <UIcon name="i-lucide-arrow-up-circle" class="size-4 shrink-0" />
        <span v-if="!collapsed" class="truncate">Update available: {{ info.latest }}</span>
      </component>
    </UTooltip>
    <IconButton v-if="!collapsed" icon="i-lucide-x" size="xs" variant="link" color="primary" tip="Dismiss" @click="dismissed = info.latest ?? ''" />
  </div>
</template>
