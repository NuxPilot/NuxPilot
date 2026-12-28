<script setup lang="ts">
import type { ChannelsOverview } from "@nuxpilot/engine/web-types";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useHub } from "~/composables/useHub";

const assistant = useAssistantName();

const props = defineProps<{ userId: string }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();

const overview = ref<ChannelsOverview | null>(null);
const loadError = ref("");
const busy = ref("");
const code = ref("");
const linkedTo = (platform: string) => !!overview.value?.identities.some((i) => i.platform === platform);
const connected = (platform: string) => !!overview.value?.channels.some((c) => c.id === platform && c.configured);

async function load() {
  try {
    overview.value = await hub.channelsOverview();
    loadError.value = "";
  } catch (e) {
    loadError.value = errorText(e);
  }
}
onMounted(load);

/**
 * Connected apps with no linked account yet: connecting the bot is only half of it, the owner
 * still has to message it and enter the code. Shown as the next step, with a link to the bot.
 */
const unlinked = computed(() => {
  const o = overview.value;
  if (!o) return [];
  return o.channels
    .filter((c) => c.configured && !o.identities.some((i) => i.platform === c.id))
    .map((c) => ({
      ...c,
      // Telegram bots open at t.me/<username>; the account shows as "@username".
      openUrl: c.id === "telegram" && c.account?.startsWith("@") ? `https://t.me/${c.account.slice(1)}` : null,
    }));
});

// While an app waits to be linked, watch for the owner's message arriving (it shows as "Waiting").
const poll = setInterval(() => {
  if (unlinked.value.length && !busy.value) void load();
}, 5000);
onBeforeUnmount(() => clearInterval(poll));

/** The hub restarts after a channel change; give it a moment, then read the new state. */
const reloadSoon = () => setTimeout(load, 1500);

async function approve() {
  busy.value = "pair";
  try {
    const r = await hub.approvePairing(code.value);
    code.value = "";
    // Export menus cache where they can send; a new link should show up there at once.
    forgetDestinations(props.userId);
    dialogs.ok(`Linked ${r.display ?? "the account"} on ${r.label}`, `They can talk to ${assistant.value} there now.`);
    await load();
  } catch (e) {
    dialogs.fail("Could not link", errorText(e));
  } finally {
    busy.value = "";
  }
}

type Identity = ChannelsOverview["identities"][number];
/** Messenger may know an account only by its number, which says nothing to people. */
const nameOf = (i: Identity) =>
  i.platform === "messenger" && (!i.display || i.display === i.platformUserId) ? `Account ending ${i.platformUserId.slice(-4)}` : (i.display ?? i.platformUserId);

async function unlink(i: Identity) {
  const ok = await dialogs.confirm({
    title: `Unlink ${nameOf(i)}?`,
    description:
      i.platform === "email"
        ? `${assistant.value} will refuse mail from this address.`
        : `Messages from this account get a pairing code again instead of reaching ${assistant.value}.`,
    confirmLabel: "Unlink",
    danger: true,
  });
  if (!ok) return;
  await hub.unlinkIdentity(i.id);
  await load();
}
</script>

<template>
  <UPageCard
    title="Channels"
    :description="`Talk to ${assistant} from messaging apps. Every channel shares the main chat, memory and files with the web app. Only accounts you link can reach ${assistant}; anyone else gets a pairing code.`"
    variant="naked"
  />

  <UAlert v-if="loadError" color="error" variant="subtle" icon="i-lucide-circle-alert" :description="loadError" />

  <UPageCard
    title="Link your account"
    :description="`Connecting a bot lets ${assistant} use that app. Linking tells ${assistant} which account there is yours, so it answers you and can send you things. Anyone else who messages the bot only gets a code.`"
    variant="subtle"
  >
    <div v-for="c in unlinked" :key="c.id" class="rounded-lg border border-primary/40 bg-primary/5 p-4 flex flex-col gap-3" :data-unlinked="c.id">
      <p class="text-sm font-medium text-highlighted">
        {{ c.label }}<template v-if="c.account"> ({{ c.account }})</template> is connected, but your {{ c.label }} account isn't linked yet.
      </p>
      <ol class="text-sm list-decimal ps-5 flex flex-col gap-1">
        <li>
          <template v-if="c.openUrl">
            <ULink :to="c.openUrl" external target="_blank" class="text-primary font-medium">Open {{ c.account }} in Telegram</ULink> and send it any message, such as “hi”.
          </template>
          <template v-else-if="c.id === 'discord'">In a DM with {{ assistant }} on Discord, type <code>/ask hello</code>. (Add it to a server first with the button on its card below.)</template>
          <template v-else>Send {{ assistant }} any message on {{ c.label }} from your own account.</template>
        </li>
        <li>It replies with a 6-digit code. This page notices your message within a few seconds (it appears under Waiting).</li>
        <li>Type the code below and press Link.</li>
      </ol>
      <UButton v-if="c.openUrl" :to="c.openUrl" external target="_blank" :label="`Open ${c.account}`" icon="i-lucide-send" class="self-start max-w-full" />
    </div>
    <form class="flex flex-wrap gap-2" @submit.prevent="approve">
      <UInput v-model="code" placeholder="123 456" inputmode="numeric" autocomplete="one-time-code" class="w-40" :ui="{ base: 'font-mono tracking-widest' }" />
      <UButton type="submit" label="Link" icon="i-lucide-link" :loading="busy === 'pair'" :disabled="code.replace(/\D/g, '').length !== 6" />
    </form>
    <div v-if="overview?.pending.length" class="text-sm text-muted">
      <p class="font-medium text-default mb-1">Waiting</p>
      <ul class="flex flex-col gap-1">
        <li v-for="p in overview.pending" :key="`${p.platform}-${p.createdAt}`" class="flex items-center gap-2">
          <UIcon :name="channelIcon(p.platform)" class="size-4" />
          <span>{{ p.display ?? "Someone" }} on {{ p.label }}</span>
          <span class="text-xs text-dimmed">{{ ago(p.createdAt) }}</span>
        </li>
      </ul>
      <p class="text-xs mt-2">Only link accounts you recognise. The code is in their chat, not here, so only someone who can see that chat can link it.</p>
    </div>
  </UPageCard>

  <template v-if="overview">
    <ChannelNotices v-model="overview.noticePreference" :user-id="userId" />
    <ChannelVoice v-if="connected('telegram')" v-model="overview.voice" :user-id="userId" :linked="linkedTo('telegram')" />
  </template>

  <UPageCard title="Linked accounts" variant="subtle">
    <ul v-if="overview?.identities.length" class="divide-y divide-default -my-2">
      <li v-for="i in overview.identities" :key="i.id" class="flex items-center gap-3 py-2">
        <UIcon :name="channelIcon(i.platform)" class="size-5 text-muted" />
        <div class="flex-1 min-w-0">
          <p class="text-sm font-medium truncate">{{ nameOf(i) }} <span class="text-muted font-normal">· {{ i.label }}</span></p>
          <p class="text-xs text-muted">Last message {{ ago(i.lastInboundAt) }}</p>
        </div>
        <UButton label="Unlink" size="sm" color="neutral" variant="ghost" @click="unlink(i)" />
      </li>
    </ul>
    <p v-else class="text-sm text-muted">No accounts linked yet.</p>
  </UPageCard>

  <template v-if="overview">
    <ChannelCard
      v-for="c in overview.channels.filter(channelShown)"
      :key="c.id"
      v-model:discord="overview.discord"
      :user-id="userId"
      :channel="c"
      :slack-manifest="overview.slackManifest"
      @restarted="reloadSoon"
    />
    <ChannelEmail :user-id="userId" :email="overview.email" @changed="load" />
  </template>
</template>
