<script setup lang="ts">
import { computed } from "vue";
import type { ToolPart } from "~/utils/chat-tools";

/** One tool call in a reply: what it did, its details, a picture it made, or the approval it waits for. */
const props = defineProps<{ userId: string; part: ToolPart }>();
const emit = defineEmits<{ respond: [approved: boolean] }>();
const assistant = useAssistantName();
const made = computed(() => madeImage(props.userId, props.part));
</script>

<template>
  <div class="my-1.5">
    <UChatTool
      :text="toolSummary(part)"
      :suffix="toolSuffix(part)"
      :icon="toolIcon(part)"
      :loading="toolRunning(part)"
      :error="toolFailed(part)"
      :streaming="toolRunning(part)"
    >
      <div class="flex flex-col gap-2 text-xs">
        <p v-if="part.state === 'output-error'" class="text-error">{{ part.errorText }}</p>
        <p v-if="browserError(part)" class="text-error">{{ browserError(part) }}</p>
        <p v-if="toolNotDone(part)" class="text-error whitespace-pre-wrap">{{ part.output }}</p>
        <pre v-if="toolDetail(part)" class="max-h-64 overflow-auto rounded-md bg-elevated p-2 font-mono whitespace-pre-wrap">{{ toolDetail(part) }}</pre>
      </div>
    </UChatTool>
    <p v-if="toolName(part) === 'set_context' && part.state === 'output-available' && !toolBlocked(part)" class="text-xs text-muted mt-1 ms-1">
      <ULink to="/learned#memory" class="text-primary">See or undo memory changes</ULink>
    </p>
    <img v-if="browserShot(part)" :src="browserShot(part)!" alt="Browser screenshot" class="mt-2 max-w-full rounded-lg border border-default" />
    <figure v-if="made" class="mt-2" data-made-image>
      <img
        :src="made.view"
        :alt="`Picture: ${(part.input as { prompt?: string } | undefined)?.prompt ?? ''}`"
        class="max-w-full sm:max-w-md rounded-lg border border-default"
        loading="lazy"
      />
      <figcaption class="text-xs text-muted mt-1 ms-1 flex flex-wrap gap-x-3">
        <a :href="made.download" :download="made.name" class="text-primary">Download</a>
        <span>Saved in Files → images</span>
        <span v-if="made.sentTo">Also sent to {{ made.sentTo }}</span>
        <span v-if="made.sendError" class="text-error">Couldn't send to Telegram: {{ made.sendError }}</span>
      </figcaption>
    </figure>
    <UAlert
      v-if="part.state === 'approval-requested'"
      class="mt-2"
      color="warning"
      variant="subtle"
      icon="i-lucide-shield-question"
      :title="`${assistant} wants to run this`"
      :description="toolSummary(part)"
      :actions="[
        { label: 'Approve', color: 'warning', variant: 'solid', onClick: () => emit('respond', true) },
        { label: 'Deny', color: 'neutral', variant: 'outline', onClick: () => emit('respond', false) },
      ]"
    >
      <template #description>
        <dl class="mt-1 max-h-48 overflow-auto text-xs space-y-1">
          <div v-for="f in toolFields(part)" :key="f.name">
            <dt class="inline font-medium">{{ f.name }}:</dt>
            <dd class="inline ms-1 whitespace-pre-wrap break-words">{{ f.value }}</dd>
          </div>
        </dl>
      </template>
    </UAlert>
  </div>
</template>
