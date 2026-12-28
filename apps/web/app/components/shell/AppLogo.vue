<script setup lang="ts">
/**
 * The NuxPilot mark. A placeholder until the real logo exists: swap public/logo.svg (also the
 * favicon) and nothing else needs to change. Decorative: the product name always sits beside it.
 */
withDefaults(defineProps<{ size?: number }>(), { size: 24 });
</script>

<template>
  <img src="/logo.svg" :width="size" :height="size" alt="" aria-hidden="true" class="shrink-0 rounded-md">
</template>
