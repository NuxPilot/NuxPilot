<script setup lang="ts">
definePageMeta({ title: "Security" });
const dialogs = useDialogs();
const passkeys = ref<{ id: string; name?: string | null; createdAt: Date | string }[]>([]);

async function load() {
  const res = await authClient.passkey.listUserPasskeys();
  passkeys.value = (res.data ?? []) as typeof passkeys.value;
}

async function add() {
  const res = await authClient.passkey.addPasskey({ name: `Passkey ${dayOnly(Date.now())}` });
  if (res?.error) dialogs.fail("Could not add a passkey", res.error.message);
  else dialogs.ok("Passkey added");
  await load();
}

async function remove(id: string) {
  const ok = await dialogs.confirm({ title: "Remove this passkey?", description: "You can no longer sign in with it.", confirmLabel: "Remove", danger: true });
  if (!ok) return;
  await authClient.passkey.deletePasskey({ id });
  await load();
}

onMounted(load);

const diag = ref<unknown>(null);
const running = ref(false);
async function runDiag() {
  running.value = true;
  try {
    diag.value = await $fetch("/api/diag/skill");
  } catch (e) {
    diag.value = errorText(e);
  } finally {
    running.value = false;
  }
}
</script>

<template>
  <UPageCard title="Passkeys" description="Sign in with your device instead of a password." variant="subtle">
    <ul v-if="passkeys.length" class="divide-y divide-default -my-2">
      <li v-for="p in passkeys" :key="p.id" class="flex items-center gap-3 py-2">
        <UIcon name="i-lucide-key-round" class="size-5 text-muted" />
        <div class="flex-1 min-w-0">
          <p class="text-sm font-medium truncate">{{ p.name || "Passkey" }}</p>
          <p class="text-xs text-muted">Added {{ dayOnly(p.createdAt) }}</p>
        </div>
        <UButton label="Remove" size="sm" color="neutral" variant="ghost" @click="remove(p.id)" />
      </li>
    </ul>
    <p v-else class="text-sm text-muted">No passkeys yet.</p>
    <div><UButton icon="i-lucide-plus" label="Add a passkey" @click="add" /></div>
  </UPageCard>

  <UPageCard title="Diagnostics" description="Runs a fixed skill in the sandbox: an allowed host gets a secret injected, a blocked host is refused." variant="subtle">
    <div><UButton label="Run sandbox self-test" color="neutral" variant="outline" :loading="running" @click="runDiag" /></div>
    <pre v-if="diag" class="text-xs font-mono whitespace-pre-wrap rounded-md bg-elevated p-3 max-h-80 overflow-auto">{{ typeof diag === "string" ? diag : JSON.stringify(diag, null, 2) }}</pre>
  </UPageCard>
</template>
