<script setup lang="ts">
import type { ShareView } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

/**
 * Share a chat as a public, read-only link: a frozen copy of the text (no tool calls, files or
 * images). Lists this chat's existing links so they can be copied again or turned off.
 */
const props = defineProps<{ userId: string; chatId: string }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();

const open = ref(false);
const busy = ref(false);
const links = ref<ShareView[]>([]);
const made = ref<{ url: string; id: string } | null>(null);
const days = ref<string>("30");
const EXPIRY = [
  { label: "1 day", value: "1" },
  { label: "7 days", value: "7" },
  { label: "30 days", value: "30" },
  { label: "Never", value: "never" },
];

const linkUrl = (token: string) => `${window.location.origin}/s/${token}`;

async function load() {
  links.value = await hub.listShares(props.chatId).catch(() => []);
}
watch(open, (o) => {
  if (o) {
    made.value = null;
    void load();
  }
});

async function create() {
  busy.value = true;
  try {
    const r = await hub.shareChat(props.chatId, days.value === "never" ? null : Number(days.value));
    made.value = { url: linkUrl(r.token), id: r.share.id };
    await navigator.clipboard.writeText(made.value.url).catch(() => {});
    await load();
  } catch (e) {
    dialogs.fail("Could not make the link", errorText(e));
  } finally {
    busy.value = false;
  }
}

async function revoke(s: ShareView) {
  try {
    await hub.revokeShare(s.id);
    if (made.value?.id === s.id) made.value = null;
    await load();
  } catch (e) {
    dialogs.fail("Could not turn the link off", errorText(e));
  }
}

function copyMade() {
  if (made.value) void navigator.clipboard.writeText(made.value.url).then(() => dialogs.ok("Copied"));
}
</script>

<template>
  <IconButton icon="i-lucide-share-2" color="neutral" variant="ghost" tip="Share chat" aria-label="Share chat" @click="open = true" />
  <UModal v-model:open="open" title="Share this chat" description="Anyone with the link can read a copy of this chat. They don't need to sign in.">
    <template #body>
      <div class="flex flex-col gap-4 text-sm">
        <ul class="text-muted list-disc pl-5 flex flex-col gap-1">
          <li>The link shows the messages as they are now. Later messages aren't added.</li>
          <li>Only the text is shared: not tool results, files, pictures or your memory.</li>
          <li>Read it through before sharing in case it mentions anything private.</li>
        </ul>

        <div v-if="made" class="flex flex-col gap-2 rounded-lg border border-(--ui-border) p-3">
          <p class="font-medium">Link made and copied</p>
          <div class="flex items-center gap-2 min-w-0">
            <code class="text-xs truncate flex-1" data-testid="share-url">{{ made.url }}</code>
            <UButton size="xs" icon="i-lucide-copy" label="Copy" color="neutral" variant="outline" @click="copyMade" />
          </div>
        </div>

        <div class="flex items-end gap-2">
          <UFormField label="Link stops working after" class="flex-1">
            <USelect v-model="days" :items="EXPIRY" class="w-full" />
          </UFormField>
          <UButton :loading="busy" icon="i-lucide-link" :label="made ? 'Make another link' : 'Make link'" @click="create" />
        </div>

        <div v-if="links.length" class="flex flex-col gap-2">
          <p class="font-medium">Links to this chat</p>
          <div v-for="s in links" :key="s.id" class="flex items-center gap-2 text-xs">
            <span class="flex-1 text-muted">
              Made {{ shortDate(s.createdAt) }} · {{ s.expiresAt ? `ends ${shortDate(s.expiresAt)}` : "no end date" }} · {{ s.views }} {{ s.views === 1 ? "view" : "views" }}
            </span>
            <UButton size="xs" color="error" variant="ghost" label="Turn off" @click="revoke(s)" />
          </div>
          <p class="text-xs text-muted">The full link is only shown once. Every link is listed in Settings → Shared links.</p>
        </div>
      </div>
    </template>
  </UModal>
</template>
