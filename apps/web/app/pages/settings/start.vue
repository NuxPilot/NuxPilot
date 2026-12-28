<script setup lang="ts">
import GettingStarted from "~/components/settings/GettingStarted.client.vue";

definePageMeta({ title: "Getting started" });

const { me } = useMe();
</script>

<template>
  <ClientOnly>
    <GettingStarted v-if="me?.user" :user-id="me.user.id" />
  </ClientOnly>
</template>
