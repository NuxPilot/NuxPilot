<script setup lang="ts">
/** A status icon that says what it means on hover (and to screen readers). */
defineProps<{ name: string; tip: string }>();
</script>

<template>
  <UTooltip :text="tip" :delay-duration="300">
    <UIcon :name="name" role="img" :aria-label="tip" />
  </UTooltip>
</template>
