<script setup lang="ts">
import { ref } from "vue";
import { DELIVER_OPTIONS } from "~/utils/deliver";

/** Messages the assistant starts (reminders, finished jobs) always land in Main; this picks the extra app. */
const props = defineProps<{ userId: string }>();
const preference = defineModel<string>({ required: true });
const assistant = useAssistantName();
const hub = useHub(props.userId);
const dialogs = useDialogs();
const busy = ref("");

const OPTIONS = DELIVER_OPTIONS.map((o) => (o.value === "auto" ? { ...o, label: "Automatically (where you last messaged from)" } : o));

async function setNotice(pref: string) {
  if (pref === preference.value) return;
  const before = preference.value;
  preference.value = pref;
  try {
    await hub.setNoticePreference(pref);
  } catch (e) {
    preference.value = before;
    dialogs.fail("Could not save", errorText(e));
  }
}

async function testNotice() {
  busy.value = "notice";
  try {
    const r = await hub.sendTestNotice();
    const label = r.messenger === "email" ? "email" : (OPTIONS.find((o) => o.value === r.messenger)?.label ?? r.messenger);
    if (r.problems.length) dialogs.fail(r.messenger ? `Sent to Main and ${label}, after a problem` : "Sent to Main only", r.problems.join("\n"));
    else if (r.messenger) dialogs.ok(`Sent to Main and ${label}`);
    else if (preference.value === "web") dialogs.ok("Sent to Main", "Web app only, as you chose.");
    else dialogs.ok("Sent to Main only", "No linked account could take it right now.");
  } catch (e) {
    dialogs.fail("Could not send", errorText(e));
  } finally {
    busy.value = "";
  }
}
</script>

<template>
  <UPageCard
    :title="`Messages ${assistant} starts`"
    :description="`Reminders and finished background jobs always appear in the main chat. ${assistant} can also send them to one messaging app. WhatsApp and Messenger only allow this within 24 hours of your last message there, and email works once you have emailed ${assistant} (it sends from the address you wrote to; your domain needs Email Sending enabled). If the chosen app can't take it, ${assistant} tries the one you used most recently.`"
    variant="subtle"
  >
    <div class="flex flex-wrap items-center gap-2">
      <USelect
        :model-value="preference"
        :items="OPTIONS"
        class="w-full sm:w-auto sm:min-w-72"
        :aria-label="`Where ${assistant} sends messages it starts`"
        @update:model-value="setNotice($event as string)"
      />
      <UButton label="Send a test" icon="i-lucide-send" color="neutral" variant="outline" :loading="busy === 'notice'" @click="testNotice" />
    </div>
  </UPageCard>
</template>
