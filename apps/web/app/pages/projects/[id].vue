<script setup lang="ts">
import ProjectPanel from "~/components/work/ProjectPanel.client.vue";

definePageMeta({ title: "Project" });

const route = useRoute();
const { me } = useMe();
const projectId = computed(() => String(route.params.id));
</script>

<template>
  <ClientOnly>
    <ProjectPanel v-if="me?.user" :key="projectId" :user-id="me.user.id" :project-id="projectId" />
    <template #fallback>
      <UDashboardPanel id="project" />
    </template>
  </ClientOnly>
</template>
