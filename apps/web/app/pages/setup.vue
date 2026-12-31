<script setup lang="ts">
definePageMeta({ layout: "auth", title: "Set up" });

const { me, refresh } = useMe();
const state = reactive({ name: "", email: "", password: "", setupToken: "" });
const ready = useEarlyForm(state);
const error = ref("");
const busy = ref(false);

async function createOwner() {
  busy.value = true;
  error.value = "";
  const { error: err } = await authClient.signUp.email(
    { name: state.name, email: state.email, password: state.password },
    { headers: state.setupToken ? { "x-setup-token": state.setupToken } : {} },
  );
  busy.value = false;
  if (err) {
    error.value = err.message || err.statusText || "Could not create the account";
    return;
  }
  await refresh();
  await navigateTo("/settings/start?welcome=1");
}
</script>

<template>
  <UCard>
    <template #header>
      <h1 class="text-lg font-semibold text-highlighted">Set up NuxPilot</h1>
      <p class="text-sm text-muted mt-1">Create the owner account. It is the only account: sign-ups close once it exists.</p>
    </template>
    <UForm :state="state" class="flex flex-col gap-4" @submit="createOwner">
      <UFormField label="Your name" name="name" required>
        <UInput v-model="state.name" autocomplete="name" class="w-full" />
      </UFormField>
      <UFormField label="Email" name="email" required>
        <UInput v-model="state.email" type="email" autocomplete="username" class="w-full" />
      </UFormField>
      <UFormField label="Password" name="password" required help="At least 12 characters. You can add a passkey next.">
        <UInput v-model="state.password" type="password" minlength="12" autocomplete="new-password" class="w-full" />
      </UFormField>
      <UFormField v-if="me?.setupNeedsToken" label="Setup token" name="setupToken" required help="Setup showed it at the end of the install. It's also in .nuxpilot/secrets.json, as SETUP_TOKEN. In Docker, it's in the log.">
        <UInput v-model="state.setupToken" type="password" autocomplete="off" class="w-full" />
      </UFormField>
      <UButton type="submit" label="Create owner account" block :disabled="!ready" :loading="busy" />
      <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-circle-alert" :description="error" />
    </UForm>
  </UCard>
</template>
