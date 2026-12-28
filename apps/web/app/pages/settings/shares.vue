<script setup lang="ts">
import SharesPanel from "~/components/settings/SharesPanel.client.vue";

definePageMeta({ title: "Shared links" });

const { me } = useMe();
</script>

<template>
  <ClientOnly>
    <SharesPanel v-if="me?.user" :user-id="me.user.id" />
  </ClientOnly>
</template>
