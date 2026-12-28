<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import type { ApprovalPolicy } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

const assistant = useAssistantName();

const props = defineProps<{ userId: string }>();
const { servers, refreshServers, addServer, removeServer, reconnectServer, setServerPolicy } = useHub(props.userId);
const dialogs = useDialogs();

const form = reactive({ name: "", url: "", bearerToken: "", keyHeader: "" });
const busy = ref(false);
const loadError = ref("");

onMounted(() => void refreshServers().catch((e) => (loadError.value = errorText(e))));

async function add() {
  busy.value = true;
  try {
    const r = await addServer({ name: form.name, url: form.url, bearerToken: form.bearerToken || undefined, keyHeader: form.keyHeader.trim() || undefined });
    Object.assign(form, { name: "", url: "", bearerToken: "", keyHeader: "" });
    if (r.state === "authenticating" && r.authUrl) {
      dialogs.ok("Sign-in needed", "Opening the connector's authorization page…");
      window.location.assign(r.authUrl);
    } else dialogs.ok("Connector added");
    await refreshServers();
  } catch (e) {
    dialogs.fail("Could not add the connector", errorText(e));
  } finally {
    busy.value = false;
  }
}

async function remove(id: string, name: string) {
  const ok = await dialogs.confirm({
    title: `Remove ${name}?`,
    description: "Its tools leave every chat and its stored sign-in is deleted.",
    confirmLabel: "Remove",
    danger: true,
  });
  if (!ok) return;
  await removeServer(id);
  await refreshServers();
}

const reconnecting = ref("");
async function reconnect(id: string) {
  reconnecting.value = id;
  try {
    const r = await reconnectServer(id);
    if (r.state === "authenticating" && r.authUrl) window.location.assign(r.authUrl);
    await refreshServers();
  } catch (e) {
    await refreshServers().catch(() => {});
    // The connector's own line gives the reason; a pop-up would only cover its buttons.
    if (!servers.value.find((s) => s.id === id)?.error) dialogs.fail("Could not reconnect", errorText(e));
  } finally {
    reconnecting.value = "";
  }
}

async function policy(id: string, p: ApprovalPolicy) {
  await setServerPolicy(id, p);
  await refreshServers();
}

const POLICIES: { value: ApprovalPolicy; label: string }[] = [
  { value: "auto", label: "Ask before actions" },
  { value: "always", label: "Ask before every call" },
  { value: "never", label: "Never ask (trusted)" },
];

const STATE_COLOR: Record<string, "success" | "error" | "warning" | "neutral"> = {
  ready: "success",
  failed: "error",
  authenticating: "warning",
};
</script>

<template>
  <UPageCard
    title="Connectors"
    :description="`Connectors plug other services (a calendar, notes, GitHub, your own tools) into ${assistant}, so it can use them in every chat. Each one is a web address the service gives you, called an MCP server. If it needs you to sign in, you're sent there. ${assistant} asks before using a tool that changes something, unless you say otherwise.`"
    variant="naked"
  />

  <UAlert v-if="loadError" color="error" variant="subtle" icon="i-lucide-circle-alert" :description="loadError" />

  <UPageCard v-if="servers.length" variant="subtle" :ui="{ container: 'divide-y divide-default gap-y-0' }">
    <div v-for="s in servers" :key="s.id" class="py-4 first:pt-0 last:pb-0 flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-2 min-w-0">
        <UIcon name="i-lucide-plug" class="size-4 text-muted shrink-0" />
        <span class="min-w-0 font-medium text-highlighted wrap-anywhere">{{ s.name }}</span>
        <UBadge :label="s.state" :color="STATE_COLOR[s.state] ?? 'neutral'" variant="subtle" size="sm" />
        <span class="w-full sm:w-auto sm:flex-1 text-xs text-muted truncate" :title="s.url">{{ s.url }}</span>
      </div>
      <p v-if="s.error" class="text-sm text-error wrap-anywhere">{{ s.error }}</p>
      <div class="flex flex-wrap items-center gap-2">
        <UButton v-if="s.authUrl && s.state === 'authenticating'" :to="s.authUrl" external label="Authorize" size="sm" icon="i-lucide-log-in" />
        <UButton v-if="s.state === 'failed'" label="Reconnect" size="sm" color="neutral" variant="outline" icon="i-lucide-refresh-cw" :loading="reconnecting === s.id" @click="reconnect(s.id)" />
        <USelect
          :model-value="s.policy"
          :items="POLICIES"
          value-key="value"
          label-key="label"
          size="sm"
          class="w-52"
          @update:model-value="(v) => policy(s.id, v as ApprovalPolicy)"
        />
        <UButton label="Remove" size="sm" color="neutral" variant="ghost" icon="i-lucide-trash-2" class="ms-auto" @click="remove(s.id, s.name)" />
      </div>
      <UCollapsible v-if="s.tools.length">
        <UButton :label="`${s.tools.length} tools`" size="xs" color="neutral" variant="link" trailing-icon="i-lucide-chevron-down" class="px-0" />
        <template #content>
          <ul class="mt-2 flex flex-col gap-1.5 text-sm">
            <li v-for="t in s.tools" :key="t.name" class="flex flex-wrap items-baseline gap-x-2">
              <code class="text-xs font-mono wrap-anywhere">{{ t.name }}</code>
              <UBadge v-if="t.readOnly" label="read-only" size="xs" color="neutral" variant="outline" />
              <span class="text-muted text-xs">{{ t.description?.slice(0, 140) }}</span>
            </li>
          </ul>
        </template>
      </UCollapsible>
    </div>
  </UPageCard>
  <UPageCard v-else variant="subtle">
    <p class="text-sm text-muted">No connectors yet.</p>
  </UPageCard>

  <UPageCard title="Add a connector" variant="subtle">
    <UForm :state="form" class="flex flex-col gap-4" @submit="add">
      <div class="grid sm:grid-cols-3 gap-4">
        <UFormField label="Name" required>
          <UInput v-model="form.name" required placeholder="GitHub" class="w-full" />
        </UFormField>
        <UFormField label="URL" required class="sm:col-span-2">
          <UInput v-model="form.url" type="url" required placeholder="https://example.com/mcp" class="w-full" />
        </UFormField>
      </div>
      <div class="grid sm:grid-cols-3 gap-4">
        <UFormField label="Key or token" hint="Optional" help="Only if the service gives you a key instead of a sign-in page. Stored encrypted." class="sm:col-span-2">
          <UInput v-model="form.bearerToken" type="password" autocomplete="off" class="w-full" />
        </UFormField>
        <UFormField label="Header name" hint="Optional" help="Only if the service says its key goes in a header of its own.">
          <UInput v-model="form.keyHeader" autocomplete="off" placeholder="x-api-key" class="w-full" />
        </UFormField>
      </div>
      <div><UButton type="submit" label="Add connector" icon="i-lucide-plus" :loading="busy" /></div>
    </UForm>
  </UPageCard>
</template>
