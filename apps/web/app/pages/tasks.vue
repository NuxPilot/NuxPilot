<script setup lang="ts">
import TasksPanel from "~/components/work/TasksPanel.client.vue";

definePageMeta({ title: "Tasks" });

const { me } = useMe();
</script>

<template>
  <ClientOnly>
    <TasksPanel v-if="me?.user" :user-id="me.user.id" />
    <template #fallback>
      <UDashboardPanel id="tasks" />
    </template>
  </ClientOnly>
</template>
