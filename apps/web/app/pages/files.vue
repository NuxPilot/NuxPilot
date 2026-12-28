<script setup lang="ts">
import FileBrowser from "~/components/work/FileBrowser.client.vue";

definePageMeta({ title: "Files" });

const { me } = useMe();
</script>

<template>
  <ClientOnly>
    <FileBrowser v-if="me?.user" :user-id="me.user.id" />
    <template #fallback>
      <UDashboardPanel id="files" />
    </template>
  </ClientOnly>
</template>
