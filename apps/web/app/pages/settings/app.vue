<script setup lang="ts">
import AppPanel from "~/components/settings/AppPanel.client.vue";

definePageMeta({ title: "App" });

const { me } = useMe();
</script>

<template>
  <ClientOnly>
    <AppPanel v-if="me?.user" :user-id="me.user.id" />
  </ClientOnly>
</template>
