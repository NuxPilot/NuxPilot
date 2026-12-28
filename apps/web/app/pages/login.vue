<script setup lang="ts">
definePageMeta({ layout: "auth", title: "Sign in" });

const { refresh } = useMe();
const state = reactive({ email: "", password: "" });
const ready = useEarlyForm(state);
const error = ref("");
const busy = ref(false);

const route = useRoute();
/** Back to where sign-in was asked for (e.g. an app's "Sign in with NuxPilot" page); only paths on this site. */
const next = computed(() => {
  const n = typeof route.query.next === "string" ? route.query.next : "";
  return n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/";
});

async function done() {
  await refresh();
  await navigateTo(next.value);
}

async function signIn() {
  busy.value = true;
  error.value = "";
  const { error: err } = await authClient.signIn.email(state);
  busy.value = false;
  if (err) error.value = err.message ?? "Sign-in failed";
  else await done();
}

async function signInPasskey() {
  error.value = "";
  const res = await authClient.signIn.passkey();
  if (res?.error) error.value = res.error.message ?? "Passkey sign-in failed";
  else await done();
}
</script>

<template>
  <UCard>
    <template #header>
      <h1 class="text-lg font-semibold text-highlighted">Sign in</h1>
    </template>
    <div class="flex flex-col gap-4">
      <UButton icon="i-lucide-key-round" label="Sign in with a passkey" block size="lg" @click="signInPasskey" />
      <USeparator label="or" />
      <UForm :state="state" class="flex flex-col gap-4" @submit="signIn">
        <UFormField label="Email" name="email" required>
          <UInput v-model="state.email" type="email" autocomplete="username webauthn" class="w-full" />
        </UFormField>
        <UFormField label="Password" name="password" required>
          <UInput v-model="state.password" type="password" autocomplete="current-password" class="w-full" />
        </UFormField>
        <UButton type="submit" label="Sign in" color="neutral" variant="outline" block :disabled="!ready" :loading="busy" />
      </UForm>
      <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-circle-alert" :description="error" />
    </div>
  </UCard>
</template>
