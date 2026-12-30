<script setup lang="ts">
/** The owner's own model server, inside the model form. One server serves every job. */
interface Server { url: string; kind: "ollama" | "lmstudio" | "openai"; hint: string | null }
interface ServerModel { id: string; name: string; context?: number; images?: boolean; tools?: boolean; unfit: string | null }

const props = defineProps<{ role: string; /** False on a self-hosted copy, which can reach the home network. */ cloudflare: boolean }>();
/** `list`: gets the server's models. Null when none is connected. */
const emit = defineEmits<{ change: [list: (() => Promise<ServerModel[]>) | null] }>();
const dialogs = useDialogs();

const NAMES = { ollama: "Ollama", lmstudio: "LM Studio", openai: "OpenAI-compatible server" };
const server = ref<Server | null>(null);
const loaded = ref(false);
const editing = ref(false);
const url = ref("");
const apiKey = ref("");
const busy = ref<"" | "connect" | "forget">("");
const problem = ref("");

function show(s: Server | null) {
  server.value = s;
  url.value = s?.url ?? "";
  apiKey.value = "";
  editing.value = false;
  emit("change", s ? async () => (await $fetch<{ models: ServerModel[] }>("/api/settings/models/server/models", { query: { role: props.role } })).models : null);
}
onMounted(async () => {
  try {
    show((await $fetch<{ server: Server | null }>("/api/settings/models/server")).server);
  } catch (e) {
    problem.value = errorText(e);
  } finally {
    loaded.value = true;
  }
});

async function connect() {
  if (busy.value || !url.value.trim()) return;
  busy.value = "connect";
  problem.value = "";
  try {
    show((await $fetch<{ server: Server }>("/api/settings/models/server", { method: "PUT", body: { url: url.value, apiKey: apiKey.value.trim() || null } })).server);
    dialogs.ok(`${NAMES[server.value!.kind]} connected`, "Now choose a model.");
  } catch (e) {
    problem.value = errorText(e);
  } finally {
    busy.value = "";
  }
}

async function forget() {
  const ok = await dialogs.confirm({ title: "Disconnect your server?", description: "Its address and key are deleted, and every job that uses it stops working until you connect it again or choose another model.", confirmLabel: "Disconnect", danger: true });
  if (!ok) return;
  busy.value = "forget";
  try {
    await $fetch("/api/settings/models/server", { method: "DELETE" });
    show(null);
  } catch (e) {
    dialogs.fail("Could not disconnect", errorText(e));
  } finally {
    busy.value = "";
  }
}
</script>

<template>
  <div v-if="loaded" class="flex flex-col gap-3" data-own-server>
    <div v-if="server && !editing" class="flex flex-wrap items-center gap-2">
      <UBadge :label="NAMES[server.kind]" color="success" variant="subtle" />
      <span class="text-sm break-all">{{ server.url }}</span>
      <span v-if="server.hint" class="text-xs text-muted">key {{ server.hint }}</span>
      <UButton label="Change" size="xs" color="neutral" variant="outline" @click="editing = true" />
      <UButton label="Disconnect" size="xs" color="neutral" variant="ghost" :loading="busy === 'forget'" @click="forget" />
    </div>
    <template v-else>
      <p class="text-sm text-muted">
        Use a model running on your own computer, with LM Studio, Ollama or another OpenAI-compatible server.
        <template v-if="cloudflare">This NuxPilot runs on Cloudflare, so the server needs a public https address and should ask for a key.</template>
        <template v-else>Turn on access from your network in LM Studio or Ollama first.</template>
      </p>
      <!-- Inside the model form, so Enter must not save the model. -->
      <UFormField label="Server address" required>
        <UInput v-model="url" :placeholder="cloudflare ? 'https://models.example.com' : 'http://192.168.1.50:1234'" autocomplete="off" class="w-full" @keydown.enter.prevent="connect" />
      </UFormField>
      <UFormField label="Key" hint="Optional" :help="server?.hint ? `Saved (${server.hint}). Leave empty to keep it for the same address.` : 'If your server asks for one. It’s encrypted when you save and never shown again.'">
        <UInput v-model="apiKey" type="password" autocomplete="off" class="w-full" @keydown.enter.prevent="connect" />
      </UFormField>
      <div class="flex gap-2">
        <UButton label="Connect" color="neutral" :loading="busy === 'connect'" :disabled="!url.trim()" @click="connect" />
        <UButton v-if="server" label="Cancel" color="neutral" variant="ghost" @click="show(server)" />
      </div>
    </template>
    <UAlert v-if="problem" color="error" variant="subtle" icon="i-lucide-circle-alert" :description="problem" />
  </div>
</template>
