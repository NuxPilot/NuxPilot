<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import type { LearnedRule, LearningProposal, LearningSignal, ReflectionRun } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

const assistant = useAssistantName();

const props = defineProps<{ userId: string }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();

const proposals = ref<LearningProposal[]>([]);
const rules = ref<LearnedRule[]>([]);
const runs = ref<ReflectionRun[]>([]);
const pendingSignals = ref(0);
const loaded = ref(false);
const busy = ref("");
/** Edited rule text, per proposal id. */
const edits = reactive<Record<string, string>>({});
const openEvidence = ref<string | null>(null);

async function load() {
  try {
    const o = await hub.learningOverview();
    proposals.value = o.proposals;
    rules.value = o.rules;
    runs.value = o.runs;
    pendingSignals.value = o.pendingSignals;
    for (const p of o.proposals) if (p.type === "rule" && p.status === "proposed" && edits[p.id] === undefined) edits[p.id] = String(p.payload.text ?? "");
  } catch (e) {
    dialogs.fail("Could not load", errorText(e));
  } finally {
    loaded.value = true;
  }
}
onMounted(load);
// A finished review notifies Main, which updates the hub's state: the cue to reload.
watch(hub.chats, () => void load());
// While a review runs, check every 5 seconds.
const poll = setInterval(() => {
  if (runs.value.some((r) => r.status === "running")) void load();
}, 5000);
onBeforeUnmount(() => clearInterval(poll));

const waiting = computed(() => proposals.value.filter((p) => p.status === "proposed"));
const history = computed(() => proposals.value.filter((p) => p.status !== "proposed").slice(0, 20));
const running = computed(() => runs.value.some((r) => r.status === "running"));

async function reviewNow() {
  busy.value = "run";
  try {
    await hub.startReflection();
    dialogs.ok("Review started", "It usually takes a minute or two. Suggestions appear here.");
    await load();
  } catch (e) {
    dialogs.fail("Could not start", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function approve(p: LearningProposal) {
  busy.value = p.id;
  try {
    const edited = p.type === "rule" && edits[p.id]?.trim() !== p.payload.text ? edits[p.id] : undefined;
    await hub.approveProposal(p.id, edited);
    dialogs.ok(
      p.type === "rule" ? "Rule learned" : p.type === "memory_prune" ? "Forgotten" : "Skill fix approved",
      p.type === "rule" ? "Every chat follows it from the next message." : undefined,
    );
    await load();
  } catch (e) {
    dialogs.fail("That didn't work", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function reject(p: LearningProposal) {
  busy.value = p.id;
  try {
    await hub.rejectProposal(p.id);
    await load();
  } finally {
    busy.value = "";
  }
}

// ---- Rules --------------------------------------------------------------------------------------

const newRule = ref("");
async function addRule() {
  try {
    await hub.addRule(newRule.value);
    newRule.value = "";
    await load();
  } catch (e) {
    dialogs.fail("Could not add it", errorText(e));
  }
}
async function editRule(r: LearnedRule) {
  const text = await dialogs.prompt({ title: "Edit rule", label: "Rule", value: r.text, confirmLabel: "Save" });
  if (text === null || text.trim() === r.text) return;
  try {
    await hub.updateRule(r.id, text);
    await load();
  } catch (e) {
    dialogs.fail("Could not save", errorText(e));
  }
}
async function toggleRule(r: LearnedRule, active: boolean) {
  try {
    await hub.setRuleActive(r.id, active);
    await load();
  } catch (e) {
    dialogs.fail("Could not change it", errorText(e));
  }
}
async function removeRule(r: LearnedRule) {
  const ok = await dialogs.confirm({ title: "Delete this rule?", description: r.text, confirmLabel: "Delete", danger: true });
  if (!ok) return;
  await hub.deleteRule(r.id);
  await load();
}

// ---- Display helpers ---------------------------------------------------------------------------

const KIND: Record<string, string> = {
  feedback_down: "Thumbs down",
  feedback_up: "Thumbs up",
  correction: "Correction",
  tool_error: "Tool failed",
  skill_error: "Skill failed",
};
const TYPE: Record<LearningProposal["type"], { label: string; icon: string }> = {
  rule: { label: "New rule", icon: "i-lucide-scroll-text" },
  memory_prune: { label: "Forget from memory", icon: "i-lucide-eraser" },
  skill_patch: { label: "Skill fix", icon: "i-lucide-hammer" },
};
const STATUS: Record<LearningProposal["status"], { label: string; color: "success" | "neutral" | "error" | "warning" }> = {
  proposed: { label: "Waiting", color: "warning" },
  approved: { label: "Approved", color: "success" },
  rejected: { label: "Rejected", color: "neutral" },
  failed: { label: "Fix failed its tests", color: "error" },
};

function describe(s: LearningSignal): string {
  const d = s.detail as Record<string, string | undefined>;
  if (s.kind === "correction") return `You said: “${d.owner ?? ""}”`;
  if (s.kind.startsWith("feedback")) return [d.comment ? `“${d.comment}”` : "", d.assistant ? `on: ${d.assistant}` : ""].filter(Boolean).join(" ");
  return toolFailure(s.tool, s.skill);
}
</script>

<template>
  <UDashboardPanel id="learned">
    <template #header>
      <UDashboardNavbar :title="`What ${assistant} learned`">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <UButton icon="i-lucide-sparkles" label="Review now" :loading="busy === 'run' || running" :disabled="running" @click="reviewNow" />
        </template>
      </UDashboardNavbar>
      <UDashboardToolbar>
        <p class="text-sm text-muted">
          Each night at 03:00 {{ assistant }} reviews failed tools, your ratings and corrections, and suggests rules, memory clean-ups and
          tested skill fixes. If there are any, you hear about it at 08:00. Nothing changes until you approve it.
          <span v-if="loaded"> {{ pendingSignals }} new thing{{ pendingSignals === 1 ? "" : "s" }} to look at since the last review.</span>
        </p>
      </UDashboardToolbar>
    </template>

    <template #body>
      <div class="flex flex-col gap-4 max-w-3xl w-full min-w-0 mx-auto">
        <h2 class="font-semibold text-highlighted">Suggestions</h2>
        <p v-if="loaded && !waiting.length" class="text-sm text-muted">Nothing waiting. Rate answers with the thumbs, or correct {{ assistant }} in chat, and the next review picks it up.</p>

        <UPageCard v-for="p in waiting" :key="p.id" variant="subtle" :ui="{ container: 'lg:grid-cols-1 min-w-0', wrapper: 'min-w-0 w-full', body: 'min-w-0 w-full' }">
          <div class="flex items-start gap-3">
            <IconTip :name="TYPE[p.type].icon" :tip="TYPE[p.type].label" class="size-5 text-muted mt-0.5" />
            <div class="flex-1 min-w-0 flex flex-col gap-2">
              <p class="text-xs text-muted">{{ TYPE[p.type].label }} · {{ dateTime(p.createdAt) }}</p>
              <UTextarea v-if="p.type === 'rule'" v-model="edits[p.id]" :rows="2" autoresize class="w-full" />
              <p v-else-if="p.type === 'memory_prune'" class="text-sm font-mono bg-elevated rounded px-2 py-1 break-words">{{ p.payload.line }}</p>
              <p v-else class="text-sm">
                <span class="font-medium">{{ p.payload.skill }}</span> v{{ p.payload.version }}: {{ p.payload.note }}
                <span v-if="p.payload.needsSecrets" class="text-warning"> · some tests need your secrets: run them on the Skills page first</span>
                <span v-else class="text-success"> · {{ p.payload.passed }} tests passed</span>
                <ULink to="/skills" class="text-primary ml-1">Review the code in Skills</ULink>
              </p>
              <p class="text-sm text-muted break-words">{{ p.why }}</p>
              <button
                v-if="p.evidence.length"
                type="button"
                class="flex items-center gap-1 text-xs text-muted hover:text-default self-start"
                @click="openEvidence = openEvidence === p.id ? null : p.id"
              >
                <UIcon :name="openEvidence === p.id ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3" />
                Based on {{ p.evidence.length }} example{{ p.evidence.length === 1 ? "" : "s" }}
              </button>
              <ul v-if="openEvidence === p.id" class="text-xs flex flex-col gap-1">
                <li v-for="s in p.evidence" :key="s.id" class="break-words">
                  <UBadge :label="KIND[s.kind] ?? s.kind" color="neutral" variant="subtle" size="sm" class="mr-1" />
                  <span class="text-muted">{{ dateTime(s.createdAt) }} ·</span> {{ describe(s) }}
                </li>
              </ul>
              <div class="flex gap-2">
                <UButton
                  :label="p.type === 'memory_prune' ? 'Forget it' : p.type === 'rule' ? 'Learn this rule' : 'Approve fix'"
                  size="sm"
                  :loading="busy === p.id"
                  :disabled="p.type === 'rule' && !edits[p.id]?.trim()"
                  @click="approve(p)"
                />
                <UButton :label="p.type === 'memory_prune' ? 'Keep it' : 'Reject'" size="sm" color="neutral" variant="ghost" @click="reject(p)" />
              </div>
            </div>
          </div>
        </UPageCard>

        <div class="pt-4">
          <h2 class="font-semibold text-highlighted">Rules</h2>
          <p class="text-sm text-muted">Every chat follows the active rules. You can add your own.</p>
        </div>
        <form class="flex gap-2" @submit.prevent="addRule">
          <UInput v-model="newRule" placeholder="e.g. Give prices in GBP unless I ask otherwise." class="flex-1" maxlength="300" />
          <UButton type="submit" label="Add" color="neutral" variant="outline" :disabled="!newRule.trim()" />
        </form>
        <p v-if="loaded && !rules.length" class="text-sm text-muted">No rules yet.</p>
        <UPageCard v-for="r in rules" :key="r.id" variant="subtle" :class="!r.active && 'opacity-60'">
          <div class="flex items-start gap-3">
            <div class="flex-1 min-w-0">
              <p class="text-sm text-highlighted break-words">{{ r.text }}</p>
              <p class="text-xs text-muted">
                {{ r.provenance.source === "owner" ? "Added by you" : "Learned from review" }} · {{ dateTime(r.createdAt) }}
                <template v-if="r.provenance.why"> · {{ r.provenance.why }}</template>
              </p>
            </div>
            <USwitch :model-value="r.active" aria-label="Active" @update:model-value="toggleRule(r, $event)" />
            <IconButton icon="i-lucide-pencil" color="neutral" variant="ghost" size="sm" tip="Edit" @click="editRule(r)" />
            <IconButton icon="i-lucide-trash" color="error" variant="ghost" size="sm" tip="Delete" @click="removeRule(r)" />
          </div>
        </UPageCard>

        <MemoryTimeline :user-id="userId" />

        <div class="pt-4">
          <h2 class="font-semibold text-highlighted">Recent reviews</h2>
        </div>
        <p v-if="loaded && !runs.length" class="text-sm text-muted">No reviews yet.</p>
        <div v-for="r in runs" :key="r.id" class="text-sm flex items-start gap-3">
          <UBadge
            :label="r.status === 'running' ? 'Running' : r.status === 'done' ? 'Done' : 'Failed'"
            :color="r.status === 'running' ? 'info' : r.status === 'done' ? 'success' : 'error'"
            variant="subtle"
            size="sm"
            class="mt-0.5"
          />
          <div class="min-w-0">
            <p class="text-muted text-xs">
              {{ dateTime(r.createdAt) }} · {{ r.trigger === "nightly" ? "nightly" : "on request" }}
              <template v-if="r.status === 'done'"> · looked at {{ r.signals }} thing{{ r.signals === 1 ? "" : "s" }} · {{ r.proposals }} suggestion{{ r.proposals === 1 ? "" : "s" }}</template>
            </p>
            <p v-if="r.summary" class="break-words">{{ r.summary }}</p>
            <p v-if="r.error" class="text-error break-words">{{ r.error }}</p>
          </div>
        </div>

        <template v-if="history.length">
          <div class="pt-4">
            <h2 class="font-semibold text-highlighted">Earlier suggestions</h2>
          </div>
          <div v-for="p in history" :key="p.id" class="text-sm flex items-start gap-3">
            <UBadge :label="STATUS[p.status].label" :color="STATUS[p.status].color" variant="subtle" size="sm" class="mt-0.5" />
            <p class="min-w-0 break-words">
              <span class="text-muted">{{ TYPE[p.type].label }}:</span>
              {{ p.payload.text ?? p.payload.line ?? `${p.payload.skill}${p.payload.error ? ` (${p.payload.error})` : ""}` }}
            </p>
          </div>
        </template>
      </div>
    </template>
  </UDashboardPanel>
</template>
