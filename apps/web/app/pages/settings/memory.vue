<script setup lang="ts">
import { DEFAULT_ASSISTANT_NAME } from "@nuxpilot/shared";
definePageMeta({ title: "Personalise" });
interface Block { content: string; updatedBy: string | null; updatedAt: string | null }

const dialogs = useDialogs();
type Label = "instructions" | "memory" | "notes";
const { data: blocks, refresh } = await useFetch<Record<Label, Block>>("/api/settings/memory");
const LABELS: Label[] = ["instructions", "memory", "notes"];
const form = reactive({ instructions: "", memory: "", notes: "" });
// What each box held when it was last loaded or saved. A reload only fills a box the owner
// hasn't touched since, so typing during a save (or in another box) is never overwritten.
const loaded: Record<Label, string> = { instructions: "", memory: "", notes: "" };
watch(
  blocks,
  (b) => {
    if (!b) return;
    for (const l of LABELS) {
      if (form[l] === loaded[l]) form[l] = b[l].content;
      loaded[l] = b[l].content;
    }
  },
  { immediate: true },
);
const saving = ref<"" | Label | "name">("");

/** "Changed by you on …" / "Changed by Pilot on …". */
function changed(b: Block | undefined) {
  if (!b?.updatedAt) return "";
  const who = b.updatedBy === "owner" ? "you" : assistant.value;
  return ` Last changed by ${who} on ${dateTime(b.updatedAt)}.`;
}

const { me } = useMe();
const assistant = useAssistantName();
const nameForm = ref(assistant.value);
watch(assistant, (n) => (nameForm.value = n));

async function saveName() {
  saving.value = "name";
  try {
    const { name } = await $fetch<{ name: string }>("/api/settings/assistant", { method: "PUT", body: { name: nameForm.value } });
    if (me.value) me.value = { ...me.value, assistantName: name };
    dialogs.ok(`Your assistant is now ${name}`, "Chats use the new name from their next message.");
  } catch (e) {
    dialogs.fail("Could not rename", errorText(e));
  } finally {
    saving.value = "";
  }
}

async function save(label: Label) {
  saving.value = label;
  try {
    const sent = form[label];
    await $fetch(`/api/settings/memory/${label}`, { method: "PUT", body: { content: sent } });
    // Saved: the box counts as unchanged if it still holds what was sent.
    loaded[label] = sent;
    const what = { instructions: "Instructions saved", memory: "Memory saved", notes: "Notes saved" }[label];
    dialogs.ok(what, "New chats use it right away; open chats pick it up after their history is cleared or compacted.");
    await refresh();
  } catch (e) {
    dialogs.fail("Could not save", errorText(e));
  } finally {
    saving.value = "";
  }
}
</script>

<template>
  <UPageCard title="Assistant name" variant="subtle">
    <template #description>
      What your assistant is called in chats, emails and channels, and in the sidebar. Leave it empty to go back to {{ DEFAULT_ASSISTANT_NAME }}.
    </template>
    <form class="flex gap-2" @submit.prevent="saveName">
      <UInput v-model="nameForm" name="assistant-name" aria-label="Assistant name" :maxlength="32" :placeholder="DEFAULT_ASSISTANT_NAME" class="flex-1" />
      <UButton type="submit" label="Rename" :loading="saving === 'name'" :disabled="nameForm.trim() === assistant" />
    </form>
  </UPageCard>

  <UPageCard title="Custom instructions" :description="`Standing instructions ${assistant} follows in every chat and channel.`" variant="subtle">
    <UTextarea v-model="form.instructions" :rows="5" autoresize :maxrows="16" placeholder="For example: Be brief. Use British English. I'm vegetarian." class="w-full" />
    <div><UButton label="Save instructions" :loading="saving === 'instructions'" @click="save('instructions')" /></div>
  </UPageCard>

  <UPageCard title="Memory: about you" variant="subtle">
    <template #description>
      What {{ assistant }} has learned about you: preferences, people, projects and decisions. {{ assistant }} keeps it up to date; you can correct it.{{ changed(blocks?.memory) }}
      Every change is listed under <ULink to="/learned#memory" class="text-primary">What {{ assistant }} learned → Memory changes</ULink>, where you can undo it.
    </template>
    <UTextarea v-model="form.memory" :rows="10" autoresize :maxrows="24" class="w-full font-mono text-sm" aria-label="Memory about you" />
    <div><UButton label="Save memory" :loading="saving === 'memory'" @click="save('memory')" /></div>
  </UPageCard>

  <UPageCard :title="`${assistant}'s notes`" variant="subtle">
    <template #description>
      {{ assistant }}'s own working notes, not about you: what works well for your requests, quirks of your tools and files, lessons from mistakes. You can edit them too.{{ changed(blocks?.notes) }}
    </template>
    <UTextarea v-model="form.notes" :rows="6" autoresize :maxrows="20" class="w-full font-mono text-sm" :aria-label="`${assistant}'s notes`" placeholder="Empty so far." />
    <div><UButton label="Save notes" :loading="saving === 'notes'" @click="save('notes')" /></div>
  </UPageCard>
</template>
