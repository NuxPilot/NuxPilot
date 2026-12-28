<script setup lang="ts">
import LearnedPanel from "~/components/learning/LearnedPanel.client.vue";

definePageMeta({ title: "Learned" });

const { me } = useMe();
</script>

<template>
  <ClientOnly>
    <LearnedPanel v-if="me?.user" :user-id="me.user.id" />
    <template #fallback>
      <UDashboardPanel id="learned" />
    </template>
  </ClientOnly>
</template>
