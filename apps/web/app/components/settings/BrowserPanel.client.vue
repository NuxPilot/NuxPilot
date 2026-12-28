<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import type { BrowserLiveView } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

const assistant = useAssistantName();

const props = defineProps<{ userId: string }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();
const view = ref<BrowserLiveView | null>(null);
const busy = ref<"" | "view" | "close">("");
const status = ref("");
// Blank tabs have nothing to watch.
const tabs = computed(() => (view.value?.open ? view.value.tabs.filter((t) => t.pageUrl && t.pageUrl !== "about:blank") : []));

async function liveView() {
  busy.value = "view";
  status.value = "";
  try {
    view.value = await hub.browserLiveView();
    if (!view.value.open) status.value = "No browser is running. It starts when a chat first uses it.";
    else if (!tabs.value.length) status.value = "The browser is running but has no pages open.";
  } catch (e) {
    dialogs.fail("Could not open Live View", errorText(e));
  } finally {
    busy.value = "";
  }
}

// Which sites the browser may open. Cloudflare blocks the rest, whatever a page tells the assistant.
const sites = reactive({ mode: "any" as "any" | "only", text: "", cdns: true });
const savingSites = ref(false);
// The form shows once the saved setting is here, so a late answer can't undo what the owner typed.
const sitesLoaded = ref(false);
const sitesError = ref("");
async function loadSites() {
  sitesError.value = "";
  try {
    const s = await hub.browserSites();
    Object.assign(sites, { mode: s.mode, text: s.sites.join("\n"), cdns: s.cdns });
    sitesLoaded.value = true;
  } catch (e) {
    // No form: saving its defaults would replace the owner's real list.
    sitesError.value = errorText(e);
  }
}
onMounted(loadSites);

async function saveSites() {
  savingSites.value = true;
  try {
    const s = await hub.setBrowserSites({ mode: sites.mode, sites: sites.text.split(/[\s,]+/).filter(Boolean), cdns: sites.cdns });
    Object.assign(sites, { mode: s.mode, text: s.sites.join("\n"), cdns: s.cdns });
    view.value = null;
    dialogs.ok(s.mode === "any" ? "The browser may open any site" : `The browser may open ${s.sites.length} site${s.sites.length === 1 ? "" : "s"}`, "The browser was restarted so this applies straight away.");
  } catch (e) {
    dialogs.fail("Could not save", errorText(e));
  } finally {
    savingSites.value = false;
  }
}

async function close() {
  const ok = await dialogs.confirm({
    title: "Close the browser?",
    description: "Every chat's tab closes, and sign-ins made in it are gone.",
    confirmLabel: "Close browser",
    danger: true,
  });
  if (!ok) return;
  busy.value = "close";
  status.value = "";
  try {
    const closed = await hub.closeBrowser();
    view.value = null;
    dialogs.ok(closed ? "Browser closed" : "No browser was running");
  } catch (e) {
    dialogs.fail("Could not close the browser", errorText(e));
  } finally {
    busy.value = "";
  }
}
</script>

<template>
  <UPageCard
    title="Browser"
    description="Chats can drive a real Chrome (Cloudflare Browser Run). Each chat gets its own tab; cookies and sign-ins are shared between them. It shuts down after 10 idle minutes."
    variant="naked"
  />

  <UAlert
    icon="i-lucide-shield-check"
    color="neutral"
    variant="subtle"
    :title="`Never give ${assistant} your password`"
    :description="`To let ${assistant} use a site you're signed in to, open Live View and sign in there yourself.`"
  />

  <UPageCard title="Sites it may open" variant="subtle" data-browser-sites>
    <template #description>
      Limit the browser to sites you trust. Cloudflare blocks every other site, so a web page can't talk {{ assistant }} into going somewhere else.
      To have {{ assistant }} ask you before each browser step, set "Use the browser" to Ask me first in Settings → Tools.
    </template>
    <UAlert
      v-if="sitesError"
      color="error"
      variant="subtle"
      title="Could not load the site list"
      :description="sitesError"
      :actions="[{ label: 'Try again', color: 'neutral', variant: 'outline', onClick: () => void loadSites() }]"
    />
    <p v-else-if="!sitesLoaded" class="text-sm text-muted">Loading…</p>
    <template v-else>
    <URadioGroup
      v-model="sites.mode"
      :items="[
        { label: 'Any site', value: 'any', description: 'No limits (the default).' },
        { label: 'Only these sites', value: 'only', description: 'Their subdomains are included: example.com covers www.example.com too.' },
      ]"
    />
    <template v-if="sites.mode === 'only'">
      <UFormField label="Sites" help="One per line, e.g. bbc.co.uk. Up to 25.">
        <UTextarea v-model="sites.text" :rows="5" placeholder="bbc.co.uk&#10;github.com" class="w-full max-w-md" />
      </UFormField>
      <UCheckbox v-model="sites.cdns" label="Also allow common CDNs" description="Most sites load their scripts, fonts and pictures from these. Without them many pages look broken." />
    </template>
    <div><UButton label="Save" :loading="savingSites" @click="saveSites" /></div>
    <p class="text-xs text-muted">Saving restarts the browser, so sign-ins made in it are gone.</p>
    </template>
  </UPageCard>

  <UPageCard variant="subtle">
    <div class="flex flex-wrap gap-2">
      <UButton label="Open Live View" icon="i-lucide-monitor-play" :loading="busy === 'view'" :disabled="!!busy" @click="liveView" />
      <UButton label="Close browser" icon="i-lucide-power" color="neutral" variant="outline" :loading="busy === 'close'" :disabled="!!busy" @click="close" />
    </div>
    <p v-if="status" class="text-sm text-muted">{{ status }}</p>
    <ul v-if="tabs.length" class="flex flex-col divide-y divide-default">
      <li v-for="t in tabs" :key="t.url" class="py-2 flex items-center gap-3 min-w-0">
        <UIcon name="i-lucide-app-window" class="size-4 text-muted shrink-0" />
        <div class="min-w-0 flex-1">
          <ULink :to="t.url" target="_blank" rel="noopener noreferrer" external class="text-sm font-medium truncate block">
            {{ t.title || t.pageUrl || "Tab" }}
          </ULink>
          <p class="text-xs text-muted truncate">{{ t.pageUrl }}</p>
        </div>
        <UIcon name="i-lucide-external-link" class="size-4 text-dimmed shrink-0" />
      </li>
    </ul>
    <UAlert
      v-if="view?.open && tabs.length"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      description="These links let anyone who has them control the browser, and stop working after about 5 minutes. Don't share them."
    />
  </UPageCard>
</template>
