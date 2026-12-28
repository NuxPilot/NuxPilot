<script setup lang="ts">
import { useSetupChecklist } from "~/composables/useSetupChecklist";

/** "Getting started 2/4" in the sidebar until the main setup steps are done (or dismissed). */
const props = defineProps<{ userId: string; collapsed?: boolean }>();
const { progress, complete, loading, load } = useSetupChecklist(props.userId);
const DISMISS_KEY = "nuxpilot-setup-dismissed";
const dismissed = ref(true);
const route = useRoute();

onMounted(() => {
  dismissed.value = localStorage.getItem(DISMISS_KEY) === "1";
  if (!dismissed.value) void load();
});
// Steps get done on other pages: check again after each page change while it's showing.
watch(() => route.path, () => {
  if (!dismissed.value && !complete.value) void load();
});
function dismiss() {
  dismissed.value = true;
  localStorage.setItem(DISMISS_KEY, "1");
}
const show = computed(() => !dismissed.value && !loading.value && !complete.value);
const tip = computed(() => `Getting started: ${progress.value.done} of ${progress.value.total} done`);
</script>

<template>
  <div v-if="show" class="flex items-center gap-1 rounded-md bg-primary/10 px-2 py-1.5 text-xs text-primary" data-setup-nudge>
    <UTooltip :text="tip" :content="{ side: 'right' }" :disabled="!collapsed">
      <NuxtLink to="/settings/start" class="flex min-w-0 flex-1 items-center gap-1.5">
        <UIcon name="i-lucide-list-checks" class="size-4 shrink-0" />
        <span v-if="!collapsed" class="truncate">Getting started · {{ progress.done }}/{{ progress.total }}</span>
      </NuxtLink>
    </UTooltip>
    <IconButton v-if="!collapsed" icon="i-lucide-x" size="xs" variant="link" color="primary" tip="Hide (still under Settings → Getting started)" @click="dismiss" />
  </div>
</template>
