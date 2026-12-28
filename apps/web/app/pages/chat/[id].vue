<script setup lang="ts">
import PilotChat from "~/components/chat/PilotChat.client.vue";

definePageMeta({ title: "Chat" });

const route = useRoute();
const { me } = useMe();
const chatId = computed(() => String(route.params.id));
</script>

<template>
  <!-- One hub per user; the server only forwards /agents/hub/<own id>[/sub/chat/<id>]. -->
  <ClientOnly>
    <PilotChat v-if="me?.user" :key="chatId" :user-id="me.user.id" :chat-id="chatId" />
    <template #fallback>
      <UDashboardPanel id="chat" />
    </template>
  </ClientOnly>
</template>
