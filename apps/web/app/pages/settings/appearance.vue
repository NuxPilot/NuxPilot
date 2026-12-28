<script setup lang="ts">
definePageMeta({ title: "Appearance" });

const colorMode = useColorMode();
const modes = [
  { label: "System", description: "Follows this device's own setting", value: "system" },
  { label: "Light", description: "Dark text on white", value: "light" },
  { label: "Dark", description: "Light text on black", value: "dark" },
];
</script>

<template>
  <UPageCard title="Light or dark" description="Applies to this browser. It's also in the menu under your name." variant="subtle">
    <!-- The choice is kept in the browser, so the server can't know which one to mark. -->
    <ClientOnly>
      <URadioGroup v-model="colorMode.preference" :items="modes" variant="table" aria-label="Light or dark" />
    </ClientOnly>
  </UPageCard>
</template>
