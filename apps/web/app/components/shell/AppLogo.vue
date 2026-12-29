<script setup lang="ts">
/**
 * The NuxPilot icon tile, for small spots beside the assistant's name. Decorative: a name always
 * sits next to it. Where the product introduces itself, use AppWordmark.
 */
withDefaults(defineProps<{ size?: number }>(), { size: 24 });
</script>

<template>
  <img src="/icon.svg" :width="size" :height="size" alt="" aria-hidden="true" class="shrink-0">
</template>
