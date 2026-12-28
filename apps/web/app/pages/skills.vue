<script setup lang="ts">
import SkillsPanel from "~/components/skills/SkillsPanel.client.vue";

definePageMeta({ title: "Skills" });

const { me } = useMe();
</script>

<template>
  <ClientOnly>
    <SkillsPanel v-if="me?.user" :user-id="me.user.id" />
    <template #fallback>
      <UDashboardPanel id="skills" />
    </template>
  </ClientOnly>
</template>
