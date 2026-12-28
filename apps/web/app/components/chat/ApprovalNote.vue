<script setup lang="ts">
import { type Approval, approvalLine } from "@nuxpilot/shared";

/** An Approve or Deny pressed in Telegram: one line, with what the tool answered folded away. */
defineProps<{ approval: Approval }>();
</script>

<template>
  <div data-approval>
    <p class="flex items-center gap-1.5"><UIcon :name="approval.approved ? 'i-lucide-check' : 'i-lucide-x'" class="size-4 shrink-0" /> {{ approvalLine(approval) }}</p>
    <details v-if="approval.output" class="mt-1 text-xs">
      <summary class="cursor-pointer text-muted">What it answered</summary>
      <pre class="mt-1 max-h-64 overflow-auto font-mono whitespace-pre-wrap">{{ approval.output }}</pre>
    </details>
  </div>
</template>
