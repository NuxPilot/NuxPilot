<script setup lang="ts">
import { useSetupChecklist } from "~/composables/useSetupChecklist";

const props = defineProps<{ userId: string }>();
const { items, loading, progress, load } = useSetupChecklist(props.userId);
onMounted(load);
const welcome = useRoute().query.welcome === "1";
const assistant = useAssistantName();
</script>

<template>
  <UAlert
    v-if="welcome"
    icon="i-lucide-party-popper"
    color="primary"
    variant="subtle"
    title="Your owner account is ready"
    :description="`You can chat with ${assistant} right now. These steps make it safer and more useful; do them whenever you like.`"
  />
  <UPageCard
    title="Getting started"
    :description="`What's set up and what's left. The first ${progress.total} matter most; the rest are optional extras. ${progress.done} of ${progress.total} done.`"
    variant="naked"
  />
  <UProgress v-if="!loading" :model-value="progress.done" :max="progress.total" size="sm" />
  <UPageCard variant="subtle">
    <p v-if="loading" class="text-sm text-muted">Checking your setup…</p>
    <ul v-else class="divide-y divide-default -my-2" data-checklist>
      <li v-for="i in items" :key="i.id" class="flex items-start gap-3 py-3" :data-item="i.id" :data-done="i.done">
        <IconTip
          :name="i.done ? 'i-lucide-circle-check' : 'i-lucide-circle'"
          :tip="i.done ? 'Done' : i.optional ? 'Optional' : 'Not done yet'"
          class="size-5 mt-0.5 shrink-0"
          :class="i.done ? 'text-success' : 'text-dimmed'"
        />
        <div class="flex-1 min-w-0">
          <p class="text-sm font-medium text-highlighted">
            {{ i.title }}
            <UBadge v-if="i.optional && (!i.done || i.levels)" label="Optional" color="neutral" variant="subtle" size="sm" class="ms-1" />
          </p>
          <p class="text-sm text-muted">{{ i.done && i.doneText ? i.doneText : i.why }}</p>
          <ul v-if="i.levels" class="mt-1 flex flex-col gap-1 text-sm">
            <li v-for="l in i.levels" :key="l.id" :data-level="l.id">
              <span class="font-medium">{{ l.title }}</span> <span class="text-muted">· {{ l.cost }}</span>
              <UBadge v-if="l.inUse" label="In use" color="success" variant="subtle" size="sm" class="ms-1" />
            </li>
          </ul>
        </div>
        <UButton
          :to="i.to"
          :label="i.done ? 'Change' : i.action"
          size="sm"
          :color="i.done ? 'neutral' : 'primary'"
          :variant="i.done ? 'ghost' : i.optional ? 'outline' : 'solid'"
        />
      </li>
    </ul>
  </UPageCard>
</template>
