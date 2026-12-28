<script setup lang="ts">
import type { SharedChat } from "@nuxpilot/db";
import { renderMarkdown } from "~/utils/markdown";

// A public, read-only copy of a chat. No sign-in (see middleware/auth.global.ts).
definePageMeta({ layout: false, title: "Shared chat" });

const route = useRoute();
const { data: chat, error } = await useFetch<SharedChat>(`/api/share/${encodeURIComponent(String(route.params.token))}`, { key: `share-${route.params.token}` });

useHead({
  title: () => chat.value?.title ?? "Shared chat",
  meta: [
    { name: "robots", content: "noindex, nofollow" },
    { name: "referrer", content: "no-referrer" },
  ],
});
const started = computed(() => (chat.value ? longDate(chat.value.startedAt) : ""));
</script>

<template>
  <div class="min-h-dvh bg-(--ui-bg)">
    <header class="border-b border-(--ui-border) bg-(--ui-bg-muted)">
      <div class="max-w-3xl mx-auto px-4 py-3 flex items-center gap-2">
        <AppLogo :size="22" />
        <span class="font-semibold">{{ PRODUCT_NAME }}</span>
        <span class="text-sm text-muted ml-auto">Shared chat · read only</span>
      </div>
    </header>

    <main class="max-w-3xl mx-auto px-4 py-8">
      <div v-if="error || !chat" class="flex flex-col items-center gap-3 text-center py-16">
        <UIcon name="i-lucide-link-2-off" class="size-10 text-muted" />
        <h1 class="text-xl font-semibold">This link isn't available</h1>
        <p class="text-muted">It doesn't exist, the person who shared it turned it off, or it has expired.</p>
      </div>

      <template v-else>
        <h1 class="text-2xl font-semibold">{{ chat.title }}</h1>
        <p class="text-sm text-muted mt-1">A chat with {{ chat.assistant }}, started {{ started }}. This is a copy: it doesn't change when the chat does.</p>
        <UAlert
          v-if="chat.truncated"
          class="mt-4"
          color="neutral"
          variant="subtle"
          icon="i-lucide-scissors"
          title="This chat was long, so only the most recent part is shown."
        />

        <div class="flex flex-col gap-6 mt-8">
          <section v-for="(m, i) in chat.messages" :key="i" :class="m.role === 'user' ? 'self-end max-w-[85%]' : ''">
            <p class="text-xs font-medium text-muted mb-1" :class="m.role === 'user' ? 'text-right' : ''">
              {{ m.role === "user" ? "User" : chat.assistant }}
            </p>
            <p v-if="m.role === 'user'" class="whitespace-pre-wrap rounded-lg bg-elevated px-4 py-2">{{ m.text }}</p>
            <!-- eslint-disable-next-line vue/no-v-html -- markdown-it with raw HTML off -->
            <div v-else class="md" v-html="renderMarkdown(m.text)" />
          </section>
        </div>

        <p class="text-xs text-muted text-center mt-12">Shared from {{ PRODUCT_NAME }}, a personal AI assistant.</p>
      </template>
    </main>
  </div>
</template>
