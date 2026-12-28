<script setup lang="ts">
import WebSearch from "~/components/settings/WebSearch.client.vue";

definePageMeta({ title: "Web search" });

const { me } = useMe();
</script>

<template>
  <ClientOnly>
    <WebSearch v-if="me?.user" :user-id="me.user.id" />
  </ClientOnly>
</template>
