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

interface SessionView { id: string; device: string; createdAt: number; usedAt: number; current: boolean }
const { data: sessionData, refresh: refreshSessions } = await useFetch<{ sessions: SessionView[] }>("/api/settings/sessions");
const sessions = computed(() => sessionData.value?.sessions ?? []);
const signingOut = ref("");

/** One device, or every other one. */
async function signOut(s?: SessionView) {
  const ok = await dialogs.confirm({
    title: s ? `Sign out ${s.device}?` : "Sign out all other devices?",
    description: `${s ? "It has" : "They have"} to sign in again to use NuxPilot. This device stays signed in.`,
    confirmLabel: "Sign out",
    danger: true,
  });
  if (!ok) return;
  signingOut.value = s?.id ?? "all";
  try {
    await $fetch(`/api/settings/sessions${s ? `/${encodeURIComponent(s.id)}` : ""}`, { method: "DELETE" });
    dialogs.ok(s ? `Signed out ${s.device}` : "Signed out your other devices");
  } catch (e) {
    dialogs.fail("Could not sign out", errorText(e));
  } finally {
    signingOut.value = "";
    await refreshSessions();
  }
}

const password = reactive({ current: "", next: "" });
const saving = ref(false);
async function changePassword() {
  saving.value = true;
  const { error } = await authClient.changePassword({ currentPassword: password.current, newPassword: password.next, revokeOtherSessions: true });
  saving.value = false;
  if (error) {
    dialogs.fail("Could not change your password", error.message);
    return;
  }
  password.current = password.next = "";
  dialogs.ok("Password changed", "Your other devices are signed out.");
  await refreshSessions();
}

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

  <UPageCard title="Password" description="Changing it signs out every other device. Your passkeys keep working." variant="subtle">
    <form class="flex flex-col gap-4 max-w-sm" @submit.prevent="changePassword">
      <UFormField label="Current password">
        <UInput v-model="password.current" type="password" autocomplete="current-password" class="w-full" />
      </UFormField>
      <UFormField label="New password" help="At least 12 characters">
        <UInput v-model="password.next" type="password" autocomplete="new-password" minlength="12" class="w-full" />
      </UFormField>
      <div><UButton type="submit" label="Change password" :loading="saving" :disabled="!password.current || password.next.length < 12" /></div>
    </form>
  </UPageCard>

  <UPageCard title="Signed-in devices" description="If you don't know one, sign it out and change your password." variant="subtle">
    <ul class="divide-y divide-default -my-2">
      <li v-for="s in sessions" :key="s.id" class="flex items-center gap-3 py-2" data-session>
        <UIcon name="i-lucide-monitor-smartphone" class="size-5 text-muted shrink-0" />
        <div class="flex-1 min-w-0">
          <p class="text-sm font-medium truncate">{{ s.device }}</p>
          <p class="text-xs text-muted">Signed in {{ dayOnly(s.createdAt) }} · last used {{ dayOnly(s.usedAt) }}</p>
        </div>
        <UBadge v-if="s.current" label="This device" color="success" variant="subtle" size="sm" />
        <UButton v-else label="Sign out" size="sm" color="neutral" variant="ghost" :loading="signingOut === s.id" @click="signOut(s)" />
      </li>
    </ul>
    <div v-if="sessions.length > 1"><UButton label="Sign out all other devices" icon="i-lucide-log-out" color="neutral" variant="outline" :loading="signingOut === 'all'" @click="signOut()" /></div>
  </UPageCard>

  <UPageCard title="Diagnostics" description="Runs a fixed skill in the sandbox: an allowed host gets a secret injected, a blocked host is refused." variant="subtle">
    <div><UButton label="Run sandbox self-test" color="neutral" variant="outline" :loading="running" @click="runDiag" /></div>
    <pre v-if="diag" class="text-xs font-mono whitespace-pre-wrap rounded-md bg-elevated p-3 max-h-80 overflow-auto">{{ typeof diag === "string" ? diag : JSON.stringify(diag, null, 2) }}</pre>
  </UPageCard>
</template>
