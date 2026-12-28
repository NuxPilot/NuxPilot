<script setup lang="ts">
definePageMeta({ title: "Tools" });

type Rule = "allow" | "ask" | "deny";
interface ToolInfo { name: string; label: string; group: string; hint: string }

const dialogs = useDialogs();
const assistant = useAssistantName();
const { data, refresh } = await useFetch<{ tools: ToolInfo[]; rules: Record<string, Exclude<Rule, "allow">> }>("/api/settings/tools");
const rules = ref<Record<string, Rule>>({});
watch(data, (d) => (rules.value = { ...(d?.rules ?? {}) }), { immediate: true });
const saving = ref("");

const choices = [
  { label: "Allow", value: "allow", icon: "i-lucide-circle-check" },
  { label: "Ask me first", value: "ask", icon: "i-lucide-shield-question" },
  { label: "Off", value: "deny", icon: "i-lucide-circle-off" },
];

const groups = computed(() => {
  const out = new Map<string, ToolInfo[]>();
  for (const t of data.value?.tools ?? []) out.set(t.group, [...(out.get(t.group) ?? []), t]);
  return [...out.entries()];
});
const changedCount = computed(() => Object.values(rules.value).filter((r) => r !== "allow").length);

function ruleOf(name: string): Rule {
  return rules.value[name] ?? "allow";
}

async function save(next: Record<string, Rule>, busy: string, what: string) {
  saving.value = busy;
  try {
    const r = await $fetch<{ rules: Record<string, Rule> }>("/api/settings/tools", { method: "PUT", body: { rules: next } });
    rules.value = { ...r.rules };
    dialogs.ok(what, "Chats use it from their next message.");
  } catch (e) {
    dialogs.fail("Could not save", errorText(e));
    await refresh();
  } finally {
    saving.value = "";
  }
}

function setRule(t: ToolInfo, rule: Rule) {
  if (rule === ruleOf(t.name)) return;
  const next = { ...rules.value, [t.name]: rule };
  if (rule === "allow") delete next[t.name];
  const word = { allow: "allowed", ask: "set to ask you first", deny: "turned off" }[rule];
  void save(next, t.name, `${t.label}: ${word}`);
}

async function resetAll() {
  const ok = await dialogs.confirm({ title: "Allow every tool again?", description: `${assistant.value} will be able to use all its tools without asking.`, confirmLabel: "Allow all" });
  if (ok) await save({}, "reset", "Every tool is allowed again");
}
</script>

<template>
  <UPageCard title="Tool rules" variant="subtle">
    <template #description>
      Choose what {{ assistant }} may do on its own.
      <ul class="mt-2 space-y-1 list-none">
        <li><strong>Allow</strong>: {{ assistant }} uses it when it helps.</li>
        <li><strong>Ask me first</strong>: in the web chat, {{ assistant }} shows what it wants to do and waits for you to press Approve. In messaging apps, scheduled tasks and helpers nobody can press Approve, so there the tool is off.</li>
        <li><strong>Off</strong>: {{ assistant }} can't use it at all.</li>
      </ul>
      <p class="mt-2">
        Connector tools have their own setting on <ULink to="/settings/connectors" class="text-primary">Connectors</ULink>.
        The safety check that stops changes after reading outside content stays on whatever you choose here.
      </p>
    </template>
    <div class="flex items-center gap-3 text-sm">
      <span class="text-muted">{{ changedCount ? `${changedCount} tool${changedCount === 1 ? "" : "s"} not on Allow.` : "Every tool is on Allow." }}</span>
      <UButton v-if="changedCount" label="Allow all" variant="outline" color="neutral" size="sm" :loading="saving === 'reset'" @click="resetAll" />
    </div>
  </UPageCard>

  <UPageCard v-for="[group, tools] in groups" :key="group" :title="group" variant="subtle">
    <ul class="divide-y divide-default">
      <li v-for="t in tools" :key="t.name" class="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0" :data-tool="t.name">
        <div class="min-w-0 flex-1">
          <p class="font-medium text-sm">{{ t.label }}</p>
          <p class="text-xs text-muted">{{ t.hint }}</p>
        </div>
        <USelect
          :model-value="ruleOf(t.name)"
          :items="choices"
          value-key="value"
          :icon="choices.find((c) => c.value === ruleOf(t.name))?.icon"
          :color="ruleOf(t.name) === 'deny' ? 'error' : ruleOf(t.name) === 'ask' ? 'warning' : 'neutral'"
          :highlight="ruleOf(t.name) !== 'allow'"
          :loading="saving === t.name"
          :aria-label="`Rule for ${t.label}`"
          class="w-44 shrink-0"
          @update:model-value="(v: string) => setRule(t, v as Rule)"
        />
      </li>
    </ul>
  </UPageCard>
</template>
