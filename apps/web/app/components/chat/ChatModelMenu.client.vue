<script setup lang="ts">
/**
 * The chat header's model button: run this one chat on another model without touching
 * Settings. Choices: Settings' chat model (the default), the background model, or any Workers
 * AI model that can use tools.
 */
const props = defineProps<{
  get: () => Promise<{ choice: string; model: string }>;
  set: (choice: string) => Promise<{ choice: string; model: string }>;
}>();
const dialogs = useDialogs();

const state = ref<{ choice: string; model: string } | null>(null);
const open = ref(false);
const saving = ref(false);

const { data: catalog } = useFetch<{ workersAi: { id: string; description: string }[] }>("/api/settings/models/catalog", {
  server: false,
  lazy: true,
  default: () => ({ workersAi: [] }),
});

const items = computed(() => [
  [
    { label: "Chat model from Settings", value: "", description: "The default for every chat" },
    { label: "Background model from Settings", value: "background", description: "Usually cheaper; the chat model if none is set" },
  ],
  (catalog.value?.workersAi ?? []).map((m) => ({ label: m.id, value: `wa:${m.id}`, description: m.description })),
]);
const selected = computed(() => items.value.flat().find((i) => i.value === state.value?.choice));

async function load() {
  try {
    state.value = await props.get();
  } catch {
    state.value = null;
  }
}
onMounted(load);

async function choose(item: { value: string } | undefined) {
  if (!item || item.value === state.value?.choice) return;
  saving.value = true;
  try {
    state.value = await props.set(item.value);
    open.value = false;
  } catch (e) {
    dialogs.fail("Could not change the model", errorText(e));
  } finally {
    saving.value = false;
  }
}

const tip = computed(() =>
  state.value ? `Model: ${state.value.model}${state.value.choice ? " (this chat only)" : ""}` : "Model for this chat",
);
</script>

<template>
  <UPopover v-model:open="open" @update:open="(o: boolean) => o && load()">
    <UTooltip :text="tip">
      <UButton
        icon="i-lucide-cpu"
        :label="state?.choice ? 'Own model' : undefined"
        :color="state?.choice ? 'primary' : 'neutral'"
        variant="ghost"
        size="sm"
        :aria-label="tip"
      />
    </UTooltip>
    <template #content>
      <div class="p-3 w-80 flex flex-col gap-2">
        <p class="text-sm font-medium">Model for this chat</p>
        <p class="text-xs text-muted">
          Now: <span class="font-mono">{{ state?.model ?? "…" }}</span>. Changing it here affects only this chat; the backup from Settings still applies.
        </p>
        <USelectMenu
          :model-value="selected"
          :items="items"
          :loading="saving"
          :search-input="{ placeholder: 'Search models…' }"
          placeholder="Choose a model…"
          class="w-full"
          aria-label="Model for this chat"
          @update:model-value="choose"
        />
      </div>
    </template>
  </UPopover>
</template>
