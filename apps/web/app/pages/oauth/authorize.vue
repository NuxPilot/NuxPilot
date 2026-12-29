<script setup lang="ts">
/**
 * "Sign in with NuxPilot": an app (Claude, ChatGPT...) sent the owner here to ask for access.
 * The owner sees which app, picks what it may do, and presses Allow or Don't allow. The sign-in
 * guard brings them back here after signing in.
 */
definePageMeta({ layout: "auth", title: "Connect an app" });

type Scope = "chat" | "read" | "write";
const route = useRoute();
const dialogs = useDialogs();
const assistant = useAssistantName();
const query = computed(() => Object.fromEntries(Object.entries(route.query).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])));
const { data } = await useFetch<{ error?: string; name?: string; returnsTo?: string; asked?: Scope[] }>("/api/oauth/client", { query });

const SCOPES: { value: Scope; label: string; description: string }[] = [
  { value: "chat", label: "Chat", description: "Ask the assistant things and have it do them." },
  { value: "read", label: "Read", description: "Search and read your past chats, files, memory and tasks." },
  { value: "write", label: "Write", description: "Save facts to memory, write files and schedule reminders (and tasks, with Chat)." },
];
const scopes = ref<Scope[]>([]);
watch(data, (d) => (scopes.value = [...(d?.asked ?? ["chat", "read"])]), { immediate: true });
const busy = ref<"" | "allow" | "deny">("");

async function decide(allow: boolean) {
  busy.value = allow ? "allow" : "deny";
  try {
    const r = await $fetch<{ redirect: string }>("/api/oauth/approve", { method: "POST", body: { query: query.value, allow, scopes: scopes.value } });
    window.location.href = r.redirect;
  } catch (e) {
    dialogs.fail("Something went wrong", errorText(e));
    busy.value = "";
  }
}
</script>

<template>
  <UCard>
    <div v-if="data?.error" class="flex flex-col gap-3">
      <h1 class="text-lg font-semibold">Can't connect this app</h1>
      <p class="text-sm text-muted">{{ data.error }}</p>
      <UButton to="/" label="Go to NuxPilot" color="neutral" variant="outline" class="self-start" />
    </div>
    <div v-else-if="data" class="flex flex-col gap-4">
      <h1 class="text-lg font-semibold">{{ data.name }} wants to connect to {{ assistant }}</h1>
      <p class="text-sm text-muted">
        After you allow it, you'll go back to <strong>{{ data.returnsTo }}</strong>. Only allow apps you started connecting yourself.
      </p>
      <UFormField label="What it can do">
        <UCheckboxGroup v-model="scopes" :items="SCOPES" value-key="value" />
      </UFormField>
      <p class="text-xs text-muted">You can remove its access any time under Settings → API &amp; MCP.</p>
      <div class="flex gap-2">
        <UButton label="Allow" icon="i-lucide-check" :loading="busy === 'allow'" :disabled="!scopes.length || busy !== ''" @click="decide(true)" />
        <UButton label="Don't allow" color="neutral" variant="outline" :loading="busy === 'deny'" :disabled="busy !== ''" @click="decide(false)" />
      </div>
    </div>
  </UCard>
</template>
