<script setup lang="ts">
import type { ChannelsOverview, DiscordStatus } from "@nuxpilot/engine/web-types";
import { computed, reactive, ref } from "vue";
import type { Channel } from "~/utils/channel-health";

/** One messaging app: its state, its connect form, and what only that app has (Discord's Instant DMs, Slack's manifest). */
const props = defineProps<{ userId: string; channel: Channel; slackManifest: ChannelsOverview["slackManifest"] }>();
const discord = defineModel<DiscordStatus | null>("discord", { required: true });
/** The hub restarts after a channel change: the page reads the new state a moment later. */
const emit = defineEmits<{ restarted: [] }>();
const assistant = useAssistantName();
const hub = useHub(props.userId);
const dialogs = useDialogs();
const busy = ref("");

const c = computed(() => props.channel);
const setup = computed(() => channelSetup(assistant.value)[c.value.id]);
const telegram = reactive({ token: "", open: false });
const formOpen = ref(false);
/** What has been typed into the connect form. */
const fields = reactive<Record<string, string>>({});

const webhookUrl = (path: string) => `${window.location.origin}${path}`;

function toggleForm() {
  formOpen.value = !formOpen.value;
  for (const k of Object.keys(fields)) delete fields[k];
}

async function connect() {
  const { id, label } = c.value;
  busy.value = id;
  try {
    let next = "Now set the webhook in the platform's settings, using the URL and token shown on this card.";
    let account: string;
    if (id === "slack") {
      account = (await hub.connectSlack(fields.botToken ?? "", fields.signingSecret ?? "")).account;
      next = "Next: in Slack's Event Subscriptions press Retry if needed, then message the app to link your account.";
    } else if (id === "discord") {
      const r = await hub.connectDiscord(fields.botToken ?? "");
      account = r.account;
      next = r.note ?? `Next: add ${assistant.value} to a server with the button on this card, then type /ask hello in a DM with it.`;
    } else {
      const r = await hub.connectChannel(id, { ...fields });
      account = r.account;
      if (r.webhook === "set") next = r.note ?? `The webhook is set. Next: message ${account} from your own account to link it.`;
      else if (r.webhook === "failed") next = `Connected, but not finished: ${r.note ?? "no reason given"}`;
      else next = r.note ?? next;
    }
    toggleForm();
    dialogs.ok(`Connected ${label}: ${account}`, next);
    emit("restarted");
  } catch (e) {
    dialogs.fail(`Could not connect ${label}`, errorText(e));
  } finally {
    busy.value = "";
  }
}

/** The Slack manifest with this app's own Events URL in it. */
function copyManifest() {
  const m = JSON.parse(JSON.stringify(props.slackManifest)) as { settings?: { event_subscriptions?: { request_url?: string } } };
  if (m.settings?.event_subscriptions) m.settings.event_subscriptions.request_url = webhookUrl("/messengers/slack/webhook");
  void copy(JSON.stringify(m, null, 2));
}

/**
 * Instant DMs: an always-open connection to Discord. It uses Cloudflare plan time around the
 * clock, so turning it on asks first and says what it costs.
 */
async function setDiscordInstant(on: boolean) {
  if (on) {
    const ok = await dialogs.confirm({
      title: "Turn on Instant DMs?",
      description:
        "NuxPilot will stay connected to Discord all the time so DMs are answered straight away. An open connection keeps one Durable Object running around the clock. " +
        "That uses about 80% of the Durable Object time included in the Workers Paid plan, so if other things also use it you may pay a little extra (roughly up to $3 a month). You can turn it off at any time.",
      confirmLabel: "Turn on",
    });
    if (!ok) return;
  }
  busy.value = "discord-mode";
  try {
    discord.value = (await hub.setDiscordMode(on ? "gateway" : "poll")) ?? discord.value;
    dialogs.ok(on ? "Instant DMs are on" : "Instant DMs are off", on ? "Connecting to Discord now." : "NuxPilot checks your DM on a timer again, and uses almost no plan time.");
  } catch (e) {
    dialogs.fail("Could not change it", errorText(e));
  } finally {
    busy.value = "";
  }
}

/** Public pages Meta asks for before it lets an app be published. */
const META_PAGES = [{ label: "Privacy policy", path: "/privacy" }, { label: "Data deletion", path: "/data-deletion" }];

async function copy(text: string) {
  await navigator.clipboard.writeText(text);
  dialogs.ok("Copied");
}

async function connectTelegram() {
  busy.value = "telegram";
  try {
    const r = await hub.connectTelegram(telegram.token);
    telegram.token = "";
    telegram.open = false;
    if (r.webhook === "set") dialogs.ok(`Connected @${r.username}`, "Next, link your own Telegram account: see Link your account at the top.");
    else dialogs.ok(`Saved @${r.username}`, r.note);
    emit("restarted");
  } catch (e) {
    dialogs.fail("Could not connect Telegram", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function disconnect() {
  const { id, label } = c.value;
  const ok = await dialogs.confirm({
    title: `Disconnect ${label}?`,
    description: "The bot stops receiving messages and its token is deleted. Linked accounts stay linked for when you reconnect.",
    confirmLabel: "Disconnect",
    danger: true,
  });
  if (!ok) return;
  busy.value = id;
  try {
    await hub.disconnectChannel(id);
    dialogs.ok(`${label} disconnected`);
    emit("restarted");
  } catch (e) {
    dialogs.fail("Could not disconnect", errorText(e));
  } finally {
    busy.value = "";
  }
}
</script>

<template>
  <UPageCard variant="subtle">
    <div class="flex flex-wrap items-center gap-3">
      <UIcon :name="channelIcon(c.id)" class="size-5 text-muted shrink-0" />
      <div class="flex-1 min-w-0 basis-40">
        <p class="font-medium text-highlighted">{{ c.label }}</p>
        <p class="text-xs text-muted wrap-anywhere">
          <template v-if="c.configured">{{ c.account }} · {{ c.source === "secret" ? "set by Worker secrets" : "connected here" }}</template>
          <template v-else>Not connected</template>
        </p>
      </div>
      <UBadge v-if="c.configured" label="On" color="success" variant="subtle" size="sm" />
      <UButton
        v-if="c.configured && c.source === 'settings'"
        label="Disconnect"
        size="sm"
        color="neutral"
        variant="ghost"
        :loading="busy === c.id"
        @click="disconnect()"
      />
      <UButton
        v-if="setup"
        :label="c.configured ? 'Update' : 'Connect'"
        size="sm"
        :variant="c.configured ? 'outline' : 'solid'"
        :color="c.configured ? 'neutral' : 'primary'"
        @click="toggleForm()"
      />
      <UButton
        v-if="c.id === 'telegram' && c.source !== 'secret'"
        :label="c.configured ? 'Replace bot' : 'Connect'"
        size="sm"
        :variant="c.configured ? 'outline' : 'solid'"
        :color="c.configured ? 'neutral' : 'primary'"
        @click="telegram.open = !telegram.open"
      />
    </div>

    <div v-if="c.configured" class="flex flex-col gap-1 text-xs" :data-health="c.id">
      <p v-for="(h, i) in channelHealth(c)" :key="i" class="flex items-start gap-1.5" :class="h.tone === 'bad' ? 'text-warning' : 'text-muted'">
        <UIcon :name="h.tone === 'bad' ? 'i-lucide-triangle-alert' : h.tone === 'good' ? 'i-lucide-circle-check' : 'i-lucide-circle-dashed'" class="size-3.5 mt-px shrink-0" />
        <span class="min-w-0 wrap-anywhere">{{ h.text }}</span>
      </p>
    </div>
    <form v-if="c.id === 'telegram' && telegram.open" class="flex flex-col gap-3 pt-2" @submit.prevent="connectTelegram">
      <ol class="text-sm text-muted list-decimal ps-5 flex flex-col gap-1">
        <li>In Telegram, message <ULink to="https://t.me/BotFather" external target="_blank" class="text-primary">@BotFather</ULink>, send <code>/newbot</code> and follow the steps.</li>
        <li>Paste the token it gives you below. NuxPilot checks it and points the bot at this app.</li>
        <li>Message your bot. It replies with a 6-digit code: type it under <em>Link your account</em> at the top of this page.</li>
      </ol>
      <UFormField label="Bot token" help="Stored in your engine only; never shown again.">
        <UInput v-model="telegram.token" type="password" autocomplete="off" placeholder="123456789:AA…" class="w-full" />
      </UFormField>
      <div><UButton type="submit" label="Connect bot" :loading="busy === 'telegram'" :disabled="!telegram.token.trim()" /></div>
    </form>

    <div v-if="setup && c.configured" class="flex flex-col gap-2 text-sm">
      <div class="flex items-center gap-2 min-w-0">
        <span class="text-muted shrink-0 w-28">Callback URL</span>
        <code class="text-xs truncate">{{ webhookUrl(c.webhookPath) }}</code>
        <IconButton icon="i-lucide-copy" size="xs" color="neutral" variant="ghost" tip="Copy callback URL" @click="copy(webhookUrl(c.webhookPath))" />
      </div>
      <div v-if="c.verifyToken" class="flex items-center gap-2 min-w-0">
        <span class="text-muted shrink-0 w-28">Verify token</span>
        <code class="text-xs truncate">{{ c.verifyToken }}</code>
        <IconButton icon="i-lucide-copy" size="xs" color="neutral" variant="ghost" tip="Copy verify token" @click="copy(c.verifyToken!)" />
      </div>
      <template v-if="c.id === 'whatsapp' || c.id === 'messenger'">
        <div v-for="p in META_PAGES" :key="p.path" class="flex items-center gap-2 min-w-0">
          <span class="text-muted shrink-0 w-28">{{ p.label }}</span>
          <code class="text-xs truncate">{{ webhookUrl(p.path) }}</code>
          <IconButton icon="i-lucide-copy" size="xs" color="neutral" variant="ghost" :tip="`Copy ${p.label.toLowerCase()} address`" @click="copy(webhookUrl(p.path))" />
        </div>
      </template>
    </div>

    <div v-if="c.id === 'discord' && c.configured && discord" class="flex flex-col gap-3 text-sm" data-discord-mode>
      <div class="flex flex-wrap gap-2">
        <UButton
          v-if="discord.inviteUrl"
          :to="discord.inviteUrl"
          external
          target="_blank"
          :label="`Add ${assistant} to a server`"
          icon="i-lucide-user-plus"
          class="max-w-full"
          size="sm"
          color="neutral"
          variant="outline"
        />
      </div>
      <USwitch
        :model-value="discord.mode === 'gateway'"
        :loading="busy === 'discord-mode'"
        label="Instant DMs (always connected)"
        :description="`Off (recommended): NuxPilot checks your DM with ${assistant} every few seconds while you're chatting and about every 45 seconds when it's quiet. It sleeps in between, so it uses almost none of your Cloudflare plan, but the first reply after a quiet spell can take up to a minute to start. On: DMs are answered instantly, but the always-open connection uses about 80% of the plan's included Durable Object time. /ask always answers straight away either way.`"
        @update:model-value="setDiscordInstant($event as boolean)"
      />
      <p class="text-xs text-muted flex items-start gap-1.5">
        <UIcon :name="discord.mode === 'gateway' && !discord.connected ? 'i-lucide-loader' : 'i-lucide-clock'" class="size-3.5 mt-px shrink-0" />
        <span>{{ discordLine(discord) }}</span>
      </p>
      <p v-if="discord.lastError" class="text-xs text-warning flex items-start gap-1.5">
        <UIcon name="i-lucide-triangle-alert" class="size-3.5 mt-px shrink-0" />
        <span class="min-w-0 wrap-anywhere">Problem {{ ago(discord.lastErrorAt) }}: {{ discord.lastError }}</span>
      </p>
    </div>

    <form v-if="setup && formOpen" class="flex flex-col gap-3 pt-2" @submit.prevent="connect()">
      <UAlert v-if="setup.warning" color="warning" variant="subtle" icon="i-lucide-info" :description="setup.warning" />
      <ol class="text-sm text-muted list-decimal ps-5 flex flex-col gap-1">
        <li v-for="(step, i) in setup.steps" :key="i">{{ step }}</li>
      </ol>
      <div v-if="c.id === 'slack'">
        <UButton label="Copy app manifest" icon="i-lucide-clipboard-copy" size="sm" color="neutral" variant="outline" @click="copyManifest" />
      </div>
      <UFormField
        v-for="f in setup.fields"
        :key="f.key"
        :label="f.label"
        :hint="f.optional ? 'Optional' : undefined"
        :help="f.help"
        :required="!f.optional"
      >
        <UInput v-model="fields[f.key]" :type="f.secret ? 'password' : 'text'" autocomplete="off" class="w-full" />
      </UFormField>
      <p class="text-xs text-muted">Secrets are stored in your engine only and never shown again.</p>
      <div><UButton type="submit" :label="`Connect ${c.label}`" :loading="busy === c.id" /></div>
    </form>
  </UPageCard>
</template>
