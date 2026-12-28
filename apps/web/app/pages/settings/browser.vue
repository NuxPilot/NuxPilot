<script setup lang="ts">
import BrowserPanel from "~/components/settings/BrowserPanel.client.vue";

definePageMeta({ title: "Browser" });

const { me } = useMe();
</script>

<template>
  <ClientOnly>
    <BrowserPanel v-if="me?.user" :user-id="me.user.id" />
  </ClientOnly>
</template>
