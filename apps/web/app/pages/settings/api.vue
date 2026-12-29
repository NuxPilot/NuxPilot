<script setup lang="ts">
definePageMeta({ title: "API & MCP" });

type Scope = "chat" | "read" | "write";
interface KeyView { id: string; name: string; scopes: Scope[]; hint: string; viaApp: boolean; createdAt: number; lastUsedAt: number | null; expiresAt: number | null }

const dialogs = useDialogs();
const assistant = useAssistantName();
const { data, refresh } = await useFetch<{ keys: KeyView[] }>("/api/settings/keys");
const keys = computed(() => data.value?.keys ?? []);

const origin = ref("");
onMounted(() => (origin.value = window.location.origin));
const mcpUrl = computed(() => `${origin.value}/mcp`);
const apiBase = computed(() => `${origin.value}/v1`);

const SCOPES: { value: Scope; label: string; hint: string }[] = [
  { value: "chat", label: "Chat", hint: "Talk to the assistant (the API, and the ask tool in MCP)." },
  { value: "read", label: "Read", hint: "Search and read past chats, files, memory and tasks." },
  { value: "write", label: "Write", hint: "Save facts to memory, write files and schedule reminders. Scheduling tasks needs Chat too, as they run later with the assistant's tools." },
];
const scopeLabel = (s: Scope) => SCOPES.find((x) => x.value === s)?.label ?? s;

const form = reactive({ name: "", scopes: ["chat", "read"] as Scope[], days: 365 });
const LIFETIMES = [
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
  { value: 365, label: "1 year" },
  { value: 0, label: "Until I remove it" },
];
const expired = (k: KeyView) => k.expiresAt !== null && k.expiresAt <= Date.now();
const creating = ref(false);
const newKey = ref<{ key: string; name: string } | null>(null);

async function create() {
  creating.value = true;
  try {
    const r = await $fetch<{ key: string; view: KeyView }>("/api/settings/keys", { method: "POST", body: { name: form.name, scopes: form.scopes, days: form.days || null } });
    newKey.value = { key: r.key, name: r.view.name };
    form.name = "";
    await refresh();
  } catch (e) {
    dialogs.fail("Could not make the key", errorText(e));
  } finally {
    creating.value = false;
  }
}

async function remove(k: KeyView) {
  const ok = await dialogs.confirm({
    title: `Remove "${k.name}"?`,
    description: "Anything using this key stops working straight away. This can't be undone.",
    confirmLabel: "Remove key",
    danger: true,
  });
  if (!ok) return;
  try {
    await $fetch(`/api/settings/keys/${encodeURIComponent(k.id)}`, { method: "DELETE" });
    dialogs.ok(`Removed "${k.name}"`);
    await refresh();
  } catch (e) {
    dialogs.fail("Could not remove the key", errorText(e));
  }
}

async function copy(text: string, what: string) {
  await navigator.clipboard.writeText(text);
  dialogs.ok(`${what} copied`);
}

const keyText = computed(() => newKey.value?.key ?? "YOUR_KEY");
const claudeCode = computed(() => `claude mcp add --transport http nuxpilot ${mcpUrl.value} --header "Authorization: Bearer ${keyText.value}"`);
const mcpJson = computed(() =>
  JSON.stringify({ mcpServers: { nuxpilot: { type: "http", url: mcpUrl.value, headers: { Authorization: `Bearer ${keyText.value}` } } } }, null, 2),
);
const curl = computed(
  () =>
    `curl ${apiBase.value}/chat/completions \\\n  -H "Authorization: Bearer ${keyText.value}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"pilot","messages":[{"role":"user","content":"What is on my list today?"}]}'`,
);

const when = (ts: number | null) => (ts ? shortDateTime(ts) : "never");
</script>

<template>
  <UPageCard title="Use NuxPilot from other apps" variant="subtle">
    <template #description>
      Other AI apps can talk to {{ assistant }} and use what it knows. There are two ways in:
    </template>
    <ul class="text-sm list-disc ps-5 flex flex-col gap-1.5">
      <li>
        <strong>MCP</strong>, for apps such as Claude, ChatGPT, Cursor and VS Code. Add this address as a connector or MCP server.
        Claude and ChatGPT then ask you to sign in and press Allow; other apps need a key from below.
      </li>
      <li>
        <strong>OpenAI-compatible API</strong>, for apps and scripts that work with OpenAI: set the base URL below, the model to <code>pilot</code>, and the API key to a key from below.
      </li>
    </ul>
    <div class="grid gap-3 sm:grid-cols-2">
      <UFormField label="MCP server address">
        <UInput :model-value="mcpUrl" readonly class="w-full" data-mcp-url>
          <template #trailing><UButton icon="i-lucide-copy" size="xs" color="neutral" variant="link" aria-label="Copy MCP address" @click="copy(mcpUrl, 'MCP address')" /></template>
        </UInput>
      </UFormField>
      <UFormField label="API base URL">
        <UInput :model-value="apiBase" readonly class="w-full">
          <template #trailing><UButton icon="i-lucide-copy" size="xs" color="neutral" variant="link" aria-label="Copy API base URL" @click="copy(apiBase, 'API base URL')" /></template>
        </UInput>
      </UFormField>
    </div>
    <p class="text-xs text-muted">
      Requests from other apps work like a scheduled task: nobody is there to press Approve, so tools you set to "Ask me first" are off, and so are connector actions that need approval.
      Tools you turned off in Settings → Tools are off here too. Each request starts fresh; {{ assistant }} doesn't change its memory from them.
    </p>
  </UPageCard>

  <UPageCard title="Make a key" variant="subtle">
    <template #description>A key works like a password for one app. Make one per app, so you can remove one without breaking the others.</template>
    <form class="flex flex-col gap-4" @submit.prevent="create">
      <UFormField label="Name" help="Which app will use it, e.g. Cursor on my laptop">
        <UInput v-model="form.name" maxlength="60" placeholder="Cursor on my laptop" class="w-full max-w-sm" />
      </UFormField>
      <UFormField label="What it can do">
        <UCheckboxGroup v-model="form.scopes" :items="SCOPES" value-key="value" label-key="label" description-key="hint" />
      </UFormField>
      <UFormField label="Works for">
        <USelect v-model="form.days" :items="LIFETIMES" class="w-48" />
      </UFormField>
      <div><UButton type="submit" label="Make key" icon="i-lucide-key-round" :loading="creating" :disabled="!form.name.trim() || !form.scopes.length" /></div>
    </form>
    <UAlert v-if="newKey" color="success" variant="subtle" icon="i-lucide-key-round" :title="`Your key for ${newKey.name}`">
      <template #description>
        <p class="mb-2">Copy it now: it is shown only this once. The examples below already have it filled in.</p>
        <div class="flex items-center gap-2">
          <code class="text-xs break-all bg-default rounded px-2 py-1 flex-1" data-new-key>{{ newKey.key }}</code>
          <UButton label="Copy" icon="i-lucide-copy" size="sm" @click="copy(newKey.key, 'Key')" />
        </div>
      </template>
    </UAlert>
  </UPageCard>

  <UPageCard title="Your keys" variant="subtle">
    <template #description>Keys you made, and keys apps got when you allowed them to sign in. Remove one and that app is cut off at once.</template>
    <p v-if="!keys.length" class="text-sm text-muted">No keys yet.</p>
    <ul v-else class="divide-y divide-default">
      <li v-for="k in keys" :key="k.id" class="flex items-center gap-3 py-2" data-access-key>
        <UIcon :name="k.viaApp ? 'i-lucide-app-window' : 'i-lucide-key-round'" class="size-4 text-muted shrink-0" />
        <div class="flex-1 min-w-0 text-sm">
          <p class="truncate">
            <span class="font-medium">{{ k.name }}</span>
            <span class="text-muted"> · ends in {{ k.hint }}{{ k.viaApp ? " · signed in" : "" }}</span>
          </p>
          <p class="text-xs text-muted">
            {{ k.scopes.map(scopeLabel).join(", ") }} · made {{ when(k.createdAt) }} · last used {{ when(k.lastUsedAt) }}
            <template v-if="k.expiresAt"> · <span :class="expired(k) ? 'text-error' : ''">{{ expired(k) ? "ended" : "works until" }} {{ shortDate(k.expiresAt) }}</span></template>
          </p>
        </div>
        <UButton label="Remove" size="sm" color="neutral" variant="ghost" @click="remove(k)" />
      </li>
    </ul>
  </UPageCard>

  <UPageCard title="Set-up examples" variant="subtle">
    <template #description>Copy one into the app. {{ newKey ? "Your new key is already in them." : "Replace YOUR_KEY with a key." }}</template>
    <div class="flex flex-col gap-4 text-sm">
      <div>
        <div class="flex items-center justify-between mb-1">
          <p class="font-medium">Claude Code</p>
          <UButton label="Copy" icon="i-lucide-copy" size="xs" color="neutral" variant="outline" @click="copy(claudeCode, 'Command')" />
        </div>
        <pre class="text-xs bg-default rounded p-2 overflow-x-auto whitespace-pre-wrap break-all">{{ claudeCode }}</pre>
      </div>
      <div>
        <div class="flex items-center justify-between mb-1">
          <p class="font-medium">Cursor, VS Code and other apps with an MCP settings file</p>
          <UButton label="Copy" icon="i-lucide-copy" size="xs" color="neutral" variant="outline" @click="copy(mcpJson, 'Settings')" />
        </div>
        <pre class="text-xs bg-default rounded p-2 overflow-x-auto">{{ mcpJson }}</pre>
      </div>
      <div>
        <p class="font-medium mb-1">Claude (claude.ai and the desktop app) and ChatGPT</p>
        <p class="text-muted">Add a custom connector with the MCP address above. No key needed: you'll be sent here to sign in and press Allow.</p>
      </div>
      <div>
        <div class="flex items-center justify-between mb-1">
          <p class="font-medium">OpenAI-compatible API (curl)</p>
          <UButton label="Copy" icon="i-lucide-copy" size="xs" color="neutral" variant="outline" @click="copy(curl, 'Command')" />
        </div>
        <pre class="text-xs bg-default rounded p-2 overflow-x-auto">{{ curl }}</pre>
      </div>
    </div>
  </UPageCard>
</template>
