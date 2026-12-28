<script setup lang="ts">
import type { WebSearchStatus } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";
import { searchLevels } from "~/composables/useWebSearchLevels";

const props = defineProps<{ userId: string }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();
const assistant = useAssistantName();
const route = useRoute();
const router = useRouter();

const status = ref<WebSearchStatus | null>(null);
const loadError = ref("");
const busy = ref<"" | "connect" | "disconnect" | "check">("");
const levels = computed(() => searchLevels(status.value));

const load = async (check: boolean) => {
  try {
    status.value = await hub.webSearchStatus(check);
    loadError.value = "";
  } catch (e) {
    loadError.value = errorText(e);
  }
};

onMounted(async () => {
  const { state, code } = route.query;
  if (typeof state === "string") {
    busy.value = "connect";
    // Back from Firecrawl. The code works once: take it out of the address, so a reload doesn't send it again.
    await router.replace({ query: {} });
    try {
      await hub.finishFirecrawl({ state, code: typeof code === "string" ? code : undefined });
      dialogs.ok("Firecrawl connected", `${assistant.value} can now search the whole web.`);
    } catch (e) {
      dialogs.fail("Firecrawl isn't connected", errorText(e));
    }
    busy.value = "";
  }
  await load(false);
  await load(true);
});

async function connect() {
  busy.value = "connect";
  try {
    window.location.assign(await hub.connectFirecrawl(window.location.origin));
  } catch (e) {
    dialogs.fail("Could not start the sign-in", errorText(e));
    busy.value = "";
  }
}

async function disconnect() {
  const ok = await dialogs.confirm({ title: "Disconnect Firecrawl?", description: "Its stored sign-in is deleted. You can connect it again at any time.", confirmLabel: "Disconnect", danger: true });
  if (!ok) return;
  busy.value = "disconnect";
  try {
    if (await hub.disconnectFirecrawl()) dialogs.ok("Firecrawl disconnected");
    else dialogs.fail("Disconnected here, but Firecrawl didn't confirm", "You can also remove NuxPilot on Firecrawl's website, under Settings → Connected apps.");
    await load(false);
  } catch (e) {
    dialogs.fail("Could not disconnect", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function check() {
  busy.value = "check";
  await load(true);
  busy.value = "";
}
</script>

<template>
  <UPageCard
    title="Web search"
    :description="`How ${assistant} searches the web. Your AI model key doesn't cover web search. There are three levels, and the best one you have is used by itself. If one stops working, the next takes over and ${assistant} tells you once.`"
    variant="naked"
  />
  <UAlert v-if="loadError" color="error" variant="subtle" icon="i-lucide-circle-alert" :description="loadError" />

  <UPageCard v-for="l in levels" :key="l.id" variant="subtle" :data-level="l.id" :data-in-use="l.inUse">
    <div class="flex flex-col gap-2 min-w-0">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-medium text-highlighted">{{ l.title }}</span>
        <UBadge v-if="l.inUse" label="In use" color="success" variant="subtle" size="sm" />
        <UBadge v-else-if="l.ready && status" label="Ready as a backup" color="neutral" variant="subtle" size="sm" />
      </div>
      <p class="text-sm">{{ l.cost }}</p>
      <p class="text-sm text-muted">{{ l.about }}</p>
      <p v-if="l.problem" class="text-sm text-warning">{{ l.problem }}</p>

      <template v-if="l.id === 'firecrawl' && status">
        <div v-if="status.firecrawl.connected"><UButton label="Disconnect" size="sm" color="neutral" variant="outline" :loading="busy === 'disconnect'" @click="disconnect" /></div>
        <template v-else>
          <p class="text-sm text-muted">Connect opens Firecrawl's website. Sign in or make a free account there, approve, and you come back here. Firecrawl then sees the search words, only while it's connected.</p>
          <div><UButton label="Connect" size="sm" icon="i-lucide-plug" :loading="busy === 'connect'" @click="connect" /></div>
        </template>
      </template>

      <template v-if="l.id === 'full' && !l.inUse">
        <ol class="list-decimal ps-5 text-sm text-muted flex flex-col gap-1">
          <li>Open the AI Gateway page in your Cloudflare dashboard.</li>
          <li>Next to <strong>Credits Available</strong>, press <strong>Manage</strong>. Add a payment card if it asks for one.</li>
          <li>Press <strong>Top-up credits</strong>, enter an amount, then press <strong>Confirm and pay</strong>.</li>
          <li>Come back here and press <strong>Check again</strong>. It can take a few minutes to show.</li>
        </ol>
        <div class="flex flex-wrap gap-2">
          <UButton to="https://dash.cloudflare.com/?to=/:account/ai/ai-gateway" target="_blank" label="Open AI Gateway" size="sm" color="neutral" variant="outline" trailing-icon="i-lucide-external-link" />
          <UButton label="Check again" size="sm" color="neutral" variant="ghost" icon="i-lucide-refresh-cw" :loading="busy === 'check'" @click="check" />
        </div>
      </template>
    </div>
  </UPageCard>
</template>
