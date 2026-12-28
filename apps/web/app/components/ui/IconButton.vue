<script setup lang="ts">
/**
 * An icon-only button with a tooltip. `tip` is both the tooltip and the accessible name, so
 * every icon says what it does on hover and to screen readers. Everything else goes to UButton
 * (props, events, and the attributes a UDropdownMenu trigger adds).
 */
defineOptions({ inheritAttrs: false });
defineProps<{ tip: string }>();
</script>

<template>
  <UTooltip :text="tip" :delay-duration="300">
    <UButton v-bind="$attrs" :aria-label="tip" />
  </UTooltip>
</template>
