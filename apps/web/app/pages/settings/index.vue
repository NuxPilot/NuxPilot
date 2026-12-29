<script setup lang="ts">
import ModelRoleForm from "~/components/settings/ModelRoleForm.vue";
import type { ModelProfileView as Profile } from "~/utils/model-profile";

definePageMeta({ title: "Model settings" });

const assistant = useAssistantName();
const { me } = useMe();

const { data: catalog } = await useFetch<{ workersAi: { id: string; name: string; description: string }[]; cloudflare: boolean }>("/api/settings/models/catalog", {
  server: false,
  default: () => ({ workersAi: [], cloudflare: true }),
});
/** A self-hosted copy has no Cloudflare models: titles use the chat model there. */
const cloudflare = computed(() => catalog.value?.cloudflare !== false);
const workersAiItems = computed(() => (catalog.value?.workersAi ?? []).map((m) => ({ label: m.id, value: m.id, description: m.description })));

interface Fallback { at: string; from: string; to: string; reason: string }
const { data, refresh } = await useFetch<{ profiles: Profile[]; lastFallback: Fallback | null }>("/api/settings/models");
const byRole = (role: string) => data.value?.profiles.find((p) => p.role === role) ?? null;

/** One tab per job. The backup takes over when the main model fails before it starts answering. */
const ROLES = computed(() => [
  {
    value: "chat",
    label: "Chat",
    description: `The model every chat, messaging app and scheduled task uses. Save and test checks that it answers before you rely on it.`,
  },
  {
    value: "chat_fallback",
    label: "Chat backup",
    optional: true,
    whenEmpty: "Without a backup, a failure of the chat model ends the reply with an error.",
    description: `Takes over when the chat model fails before it starts answering: out of credit, rate limited, a wrong key, or the provider is down. Pick one from a different provider, so one outage doesn't stop both.`,
  },
  {
    value: "background",
    label: "Background",
    optional: true,
    whenEmpty: cloudflare.value ? "Chat titles use the built-in Workers AI model; research and the nightly review use the chat model." : "Uses the chat model.",
    description: `Work you don't watch: chat titles, research jobs and the nightly review of ${assistant.value}'s mistakes. A cheaper model here saves money. ${cloudflare.value ? "Empty: titles use the built-in Workers AI model, research and the review use the chat model." : "Empty: all of it uses the chat model."}`,
  },
  {
    value: "background_fallback",
    label: "Background backup",
    optional: true,
    whenEmpty: "Without it, background work falls back to the chat backup (titles have none).",
    description: "Takes over when the background model fails before it starts answering.",
  },
  {
    value: "vision",
    label: "Images",
    optional: true,
    whenEmpty: "Photos go straight to the chat model.",
    description: `Only needed when your chat model can't see pictures (many Workers AI models can't; DeepSeek Flash, Claude, GPT and Gemini can). When set, it describes each photo you send, and the chat model gets the description. Pick a model that accepts images.`,
  },
]);
const tab = ref("chat");
const current = computed(() => ROLES.value.find((r) => r.value === tab.value)!);
const tabs = computed(() =>
  // A tick on roles with a saved model; a dashed circle on optional ones left empty.
  ROLES.value.map((r) => ({ label: r.label, value: r.value, icon: byRole(r.value) ? "i-lucide-circle-check" : r.optional ? "i-lucide-circle-dashed" : "i-lucide-cpu" })),
);
</script>

<template>
  <UAlert
    v-if="data?.lastFallback"
    color="warning"
    variant="subtle"
    icon="i-lucide-life-buoy"
    title="The backup model took over recently"
    :description="`${dateTime(data.lastFallback.at)}: ${data.lastFallback.from} failed (${data.lastFallback.reason}), so ${data.lastFallback.to} answered instead. If this keeps happening, check that model's key, credit or limits.`"
    class="mb-4"
  />
  <!-- The five tabs need a tablet's width; a phone gets a drop-down with the full names. -->
  <USelect
    v-model="tab"
    :items="tabs"
    value-key="value"
    :icon="tabs.find((t) => t.value === tab)?.icon"
    aria-label="Model job"
    class="md:hidden w-full mb-4"
  />
  <UTabs v-model="tab" :items="tabs" :content="false" variant="link" class="hidden md:flex mb-4" />
  <ModelRoleForm
    :key="current.value"
    :user-id="me?.user?.id ?? ''"
    :role="current.value"
    :description="current.description"
    :optional="current.optional"
    :when-empty="current.whenEmpty"
    :saved="byRole(current.value)"
    :profiles="data?.profiles ?? []"
    :workers-ai-items="workersAiItems"
    :cloudflare="cloudflare"
    :reload="refresh"
  />
</template>
