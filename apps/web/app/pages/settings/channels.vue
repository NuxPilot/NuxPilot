<script setup lang="ts">
import ChannelsPanel from "~/components/channels/ChannelsPanel.client.vue";

definePageMeta({ title: "Channels" });

const { me } = useMe();
</script>

<template>
  <ClientOnly>
    <ChannelsPanel v-if="me?.user" :user-id="me.user.id" />
  </ClientOnly>
</template>
