<script setup lang="ts">
import Connectors from "~/components/settings/Connectors.client.vue";

definePageMeta({ title: "Connectors" });

const route = useRoute();
const { me } = useMe();
const notice = computed(() => {
  const q = String(route.query.mcp ?? "");
  if (!q) return null;
  return q === "connected"
    ? { ok: true, text: "Connector authorized." }
    : { ok: false, text: `Connector authorization failed: ${decodeURIComponent(q.replace(/^error:/, ""))}` };
});
</script>

<template>
  <UAlert
    v-if="notice"
    :color="notice.ok ? 'success' : 'error'"
    variant="subtle"
    :icon="notice.ok ? 'i-lucide-circle-check' : 'i-lucide-circle-alert'"
    :description="notice.text"
  />
  <ClientOnly>
    <Connectors v-if="me?.user" :user-id="me.user.id" />
  </ClientOnly>
</template>
