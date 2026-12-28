<script setup lang="ts">
import { reactive, ref } from "vue";
import type { ToolSecret } from "~/utils/tool-secret";

/** "Secrets for skills": API keys that are added to requests, never shown to scripts. */
defineProps<{ secrets: ToolSecret[]; loaded: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const dialogs = useDialogs();
const busy = ref("");

const blankSecret = () => ({ open: false, id: "", name: "", secret: "", headerName: "Authorization", headerPrefix: "Bearer ", hosts: "" });
const secretForm = reactive(blankSecret());

function newSecret(name = "", hosts: string[] = []) {
  Object.assign(secretForm, blankSecret(), { open: true, name, hosts: hosts.join(", ") });
}

function editSecret(s: ToolSecret) {
  Object.assign(secretForm, {
    open: true,
    id: s.id,
    name: s.name,
    secret: "",
    headerName: s.headerName ?? "Authorization",
    headerPrefix: s.headerPrefix ?? "",
    hosts: s.allowedHosts.join(", "),
  });
}

async function saveSecret() {
  busy.value = "secret";
  try {
    await $fetch("/api/skills/secrets", {
      method: "PUT",
      body: {
        id: secretForm.id || undefined,
        name: secretForm.name.trim(),
        secret: secretForm.secret || undefined,
        headerName: secretForm.headerName.trim() || "Authorization",
        headerPrefix: secretForm.headerPrefix,
        allowedHosts: secretForm.hosts.split(/[\s,]+/).filter(Boolean),
      },
    });
    Object.assign(secretForm, blankSecret());
    emit("changed");
  } catch (e) {
    dialogs.fail("Could not save the secret", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function removeSecret(s: ToolSecret) {
  const ok = await dialogs.confirm({
    title: `Delete ${s.name}?`,
    description: "Skills that use it will get errors from the service until you add it again.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  await $fetch(`/api/skills/secrets/${encodeURIComponent(s.id)}`, { method: "DELETE" });
  emit("changed");
}

/** A skill names a secret it needs: the page starts the form with that name and the skill's hosts. */
defineExpose({ newSecret });
</script>

<template>
  <!-- Tool secrets -->
  <div class="flex items-center justify-between pt-4">
    <div>
      <h2 class="font-semibold text-highlighted">Secrets for skills</h2>
      <p class="text-sm text-muted">
        API keys skills need. Each is added as a header only to requests for the hosts you list; scripts never see it.
      </p>
    </div>
    <UButton icon="i-lucide-plus" label="Add secret" color="neutral" variant="outline" @click="newSecret()" />
  </div>

  <UPageCard v-if="secretForm.open" variant="subtle">
    <form class="flex flex-col gap-3" @submit.prevent="saveSecret">
      <UFormField label="Name" help="As the skill names it, e.g. OPENWEATHER_KEY." required>
        <UInput v-model="secretForm.name" class="w-72 font-mono" />
      </UFormField>
      <UFormField :label="secretForm.id ? 'New value (leave empty to keep it)' : 'Value'" :required="!secretForm.id">
        <UInput v-model="secretForm.secret" type="password" autocomplete="off" class="w-full" />
      </UFormField>
      <UFormField label="Hosts it may be sent to" help="Exact hostnames, separated by commas." required>
        <UInput v-model="secretForm.hosts" placeholder="api.example.com" class="w-full" />
      </UFormField>
      <div class="flex flex-wrap gap-3">
        <UFormField label="Header">
          <UInput v-model="secretForm.headerName" class="w-48" />
        </UFormField>
        <UFormField label="Prefix" help="Before the value, e.g. “Bearer ”. Empty for none.">
          <UInput v-model="secretForm.headerPrefix" class="w-40" />
        </UFormField>
      </div>
      <div class="flex gap-2">
        <UButton type="submit" label="Save" :loading="busy === 'secret'" :disabled="!secretForm.name.trim() || !secretForm.hosts.trim() || (!secretForm.id && !secretForm.secret)" />
        <UButton label="Cancel" color="neutral" variant="ghost" @click="secretForm.open = false" />
      </div>
    </form>
  </UPageCard>

  <p v-if="loaded && !secrets.length && !secretForm.open" class="text-sm text-muted">No secrets yet.</p>

  <UPageCard v-for="k in secrets" :key="k.id" variant="subtle">
    <div class="flex items-center gap-3">
      <UIcon name="i-lucide-key-round" class="size-5 text-muted" />
      <div class="flex-1 min-w-0">
        <p class="font-mono text-sm text-highlighted">{{ k.name }} <span class="text-muted">{{ k.hint }}</span></p>
        <p class="text-xs text-muted">{{ k.headerName ?? "Authorization" }}: {{ k.headerPrefix }}… → {{ k.allowedHosts.join(", ") }}</p>
      </div>
      <IconButton icon="i-lucide-pencil" color="neutral" variant="ghost" size="sm" tip="Edit" @click="editSecret(k)" />
      <IconButton icon="i-lucide-trash" color="error" variant="ghost" size="sm" tip="Delete" @click="removeSecret(k)" />
    </div>
  </UPageCard>
</template>
