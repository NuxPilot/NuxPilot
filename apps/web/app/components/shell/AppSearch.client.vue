<script setup lang="ts">
import type { MessageHit } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

const assistant = useAssistantName();

// ⌘K / Ctrl+K: jump to a chat or page, or start a new chat.
const props = defineProps<{ userId: string }>();
const hub = useHub(props.userId);
const { chats, createChat } = hub;

// Words typed here also search inside messages (the same index the assistant's search_chats uses).
const term = ref("");
const loading = ref(false);
const found = ref<MessageHit[]>([]);
let timer: ReturnType<typeof setTimeout> | undefined;
let asked = 0;
watch(term, (q) => {
  clearTimeout(timer);
  const query = q.trim();
  if (query.length < 3) {
    found.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  timer = setTimeout(async () => {
    const mine = ++asked;
    try {
      const hits = await hub.searchMessages(query);
      if (mine === asked) found.value = hits;
    } catch {
      if (mine === asked) found.value = [];
    } finally {
      if (mine === asked) loading.value = false;
    }
  }, 300);
});
onBeforeUnmount(() => clearTimeout(timer));

/** The snippet marks matches «like this»; show them as plain text with the words kept. */
const plain = (s: string) => s.replace(/[«»]/g, "");

const groups = computed(() => [
  {
    id: "actions",
    label: "Actions",
    items: [
      {
        label: "New chat",
        icon: "i-lucide-square-pen",
        onSelect: async () => navigateTo(`/chat/${(await createChat()).id}`),
      },
    ],
  },
  {
    id: "chats",
    label: "Chats",
    items: [...chats.value]
      .sort((a, b) => Number(b.main) - Number(a.main) || b.updatedAt - a.updatedAt)
      .map((c) => ({ label: c.title, suffix: c.preview, icon: c.main ? "i-lucide-star" : "i-lucide-message-square", to: `/chat/${c.id}` })),
  },
  {
    id: "messages",
    label: "In messages",
    // Already matched by the server; the box's own filter would hide hits whose title doesn't match.
    ignoreFilter: true,
    items: found.value.map((h) => ({
      label: plain(h.snippet),
      suffix: `${h.title} · ${h.day}`,
      icon: h.role === "user" ? "i-lucide-user" : "i-lucide-bot",
      to: `/chat/${h.chatId}`,
    })),
  },
  {
    id: "pages",
    label: "Go to",
    items: [
      { label: "Tasks and reminders", icon: "i-lucide-alarm-clock", to: "/tasks" },
      { label: "Skills", icon: "i-lucide-hammer", to: "/skills" },
      { label: `What ${assistant.value} learned`, icon: "i-lucide-lightbulb", to: "/learned" },
      { label: "Files", icon: "i-lucide-folder", to: "/files" },
      ...SETTINGS_SECTIONS.map((s) => ({ label: `Settings: ${s.label}`, suffix: s.about, icon: s.icon, to: s.to })),
    ],
  },
]);
</script>

<template>
  <!-- The usual 12 results a group would leave out some Settings pages. -->
  <UDashboardSearch v-model:search-term="term" :fuse="{ resultLimit: 30 }" :groups="groups" :loading="loading" placeholder="Search chats, messages and pages…" />
</template>
