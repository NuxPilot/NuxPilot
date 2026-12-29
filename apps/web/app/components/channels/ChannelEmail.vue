<script setup lang="ts">
import type { ChannelsOverview } from "@nuxpilot/engine/web-types";
import { reactive, ref } from "vue";

const props = defineProps<{ userId: string; email: ChannelsOverview["email"] }>();
const emit = defineEmits<{ changed: [] }>();
const assistant = useAssistantName();
const hub = useHub(props.userId);
const dialogs = useDialogs();
const busy = ref("");

const emailForm = reactive({ address: "", open: false });

async function addEmail() {
  busy.value = "email";
  try {
    await hub.linkEmailAddress(emailForm.address);
    emailForm.address = "";
    emailForm.open = false;
    emit("changed");
  } catch (e) {
    dialogs.fail("Could not add the address", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function cancel(address: string) {
  try {
    await hub.cancelEmailAddress(address);
    emit("changed");
  } catch (e) {
    dialogs.fail("Could not cancel", errorText(e));
  }
}
const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
</script>

<template>
  <UPageCard variant="subtle">
    <div class="flex flex-wrap items-center gap-3">
      <UIcon name="i-lucide-mail" class="size-5 text-muted shrink-0" />
      <div class="flex-1 min-w-0 basis-40">
        <p class="font-medium text-highlighted">Email</p>
        <p class="text-xs text-muted wrap-anywhere">
          <template v-if="email.assistantAddress">{{ email.assistantAddress }} · last mail {{ ago(email.lastInboundAt) }}</template>
          <template v-else>No mail received yet</template>
        </p>
      </div>
      <UBadge v-if="email.assistantAddress" label="On" color="success" variant="subtle" size="sm" />
      <UButton label="Add an address" size="sm" color="neutral" variant="outline" @click="emailForm.open = !emailForm.open" />
    </div>
    <div class="text-sm text-muted flex flex-col gap-2">
      <p>
        Email {{ assistant }} from <span class="text-default wrap-anywhere">{{ email.accountAddress ?? "your account address" }}</span> or any address you add here.
        Put {{ assistant }}'s address in To (not Cc). Mail from anyone else, or that fails SPF/DKIM/DMARC checks, is refused. {{ assistant }} replies in the same thread; attachments are saved to Files.
      </p>
      <UAlert
        v-if="email.lastError"
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        :title="`Last email to you failed ${ago(email.lastErrorAt)}`"
        :description="email.lastError"
      />
      <details>
        <summary class="cursor-pointer text-default">Set up an address for {{ assistant }}</summary>
        <ol class="list-decimal ps-5 mt-2 flex flex-col gap-1">
          <li>You need a domain on Cloudflare that doesn't already receive mail somewhere else. In the dashboard, open <em>Compute</em> → <em>Email Service</em> → <em>Email Routing</em>, press <em>Onboard Domain</em> and choose it (Cloudflare adds the DNS records).</li>
          <li>Click the domain, open <em>Routing Rules</em> and press <em>Create routing rule</em>. Enter an address such as <code>{{ assistant.toLowerCase() }}@yourdomain</code> with the action <em>Send to a Worker</em> and pick <code>nuxpilot-engine</code> (NuxPilot's engine).</li>
          <li>Open <em>Email Service</em> → <em>Email Sending</em>, press <em>Onboard Domain</em> and choose the same domain, so {{ assistant }} can send mail from that address.</li>
          <li>Send that address an email from your account address. The reply comes back in a moment, and the address shows above.</li>
        </ol>
      </details>
    </div>
    <form v-if="emailForm.open" class="flex flex-wrap gap-2" @submit.prevent="addEmail">
      <UInput v-model="emailForm.address" type="email" placeholder="you@example.com" class="flex-1 min-w-56" />
      <UButton type="submit" label="Add" :loading="busy === 'email'" :disabled="!emailForm.address.includes('@')" />
    </form>
    <UAlert v-for="p in email.pending" :key="p.address" color="info" variant="subtle" icon="i-lucide-mail-check" :title="`Confirm ${p.address}`" data-pending-email>
      <template #description>
        <p>
          Send an email from that address to {{ email.assistantAddress ?? `${assistant}'s address` }} with
          <strong class="font-mono whitespace-nowrap">{{ spaced(p.code) }}</strong> as the subject, before {{ timeOnly(p.expiresAt) }}.
          {{ assistant }} replies once it works.
        </p>
        <UButton class="mt-2" label="Cancel" size="xs" color="neutral" variant="outline" @click="cancel(p.address)" />
      </template>
    </UAlert>
  </UPageCard>
</template>
