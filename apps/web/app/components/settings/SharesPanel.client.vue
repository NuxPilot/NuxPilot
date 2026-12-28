<script setup lang="ts">
import type { ShareView } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

/** Every share link the owner has made, with how often each was opened, and a way to turn it off. */
const props = defineProps<{ userId: string }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();

const links = ref<ShareView[] | null>(null);
async function load() {
  try {
    links.value = await hub.listShares();
  } catch (e) {
    links.value = [];
    dialogs.fail("Could not load your links", errorText(e));
  }
}
onMounted(load);

const now = Date.now();
const expired = (s: ShareView) => s.expiresAt !== null && s.expiresAt <= now;

async function revoke(s: ShareView) {
  const ok = await dialogs.confirm({
    title: `Turn off the link to "${s.title}"?`,
    description: "Anyone who opens it after this sees that it isn't available. This can't be undone, but you can make a new link from the chat.",
    confirmLabel: "Turn off",
    danger: true,
  });
  if (!ok) return;
  try {
    await hub.revokeShare(s.id);
    dialogs.ok("Link turned off");
    await load();
  } catch (e) {
    dialogs.fail("Could not turn the link off", errorText(e));
  }
}
</script>

<template>
  <UPageCard title="Shared links" variant="subtle">
    <template #description>
      Links you made with Share in a chat. Each shows a read-only copy of the chat's text as it was when you made it. Anyone with a link can read it, so turn off links you no longer need.
    </template>
    <p v-if="links && !links.length" class="text-sm text-muted">
      No shared links. To share a chat, open it and press the share button at the top.
    </p>
    <ul v-else-if="links" class="divide-y divide-default">
      <li v-for="s in links" :key="s.id" class="flex items-center gap-3 py-2" data-share>
        <UIcon name="i-lucide-link" class="size-4 text-muted shrink-0" />
        <div class="flex-1 min-w-0 text-sm">
          <p class="truncate">
            <NuxtLink :to="`/chat/${s.chatId}`" class="font-medium hover:underline">{{ s.title }}</NuxtLink>
            <UBadge v-if="expired(s)" label="Expired" color="neutral" variant="subtle" size="sm" class="ms-2" />
          </p>
          <p class="text-xs text-muted">
            {{ s.messages }} {{ s.messages === 1 ? "message" : "messages" }} · made {{ shortDate(s.createdAt) }} ·
            {{ s.expiresAt ? `${expired(s) ? "ended" : "ends"} ${shortDate(s.expiresAt)}` : "no end date" }} ·
            opened {{ s.views }} {{ s.views === 1 ? "time" : "times" }}{{ s.lastViewedAt ? `, last ${shortDate(s.lastViewedAt)}` : "" }}
          </p>
        </div>
        <UButton size="sm" color="error" variant="ghost" label="Turn off" @click="revoke(s)" />
      </li>
    </ul>
  </UPageCard>
</template>
