<script setup lang="ts">
import type { SkillVersionDetail } from "@nuxpilot/engine/web-types";
import { computed, ref, watch } from "vue";

/** One version of a skill: what it may reach, how its tests went, its files, and the decision. */
const props = defineProps<{ userId: string; secretNames: Set<string> }>();
const detail = defineModel<SkillVersionDetail>({ required: true });
const emit = defineEmits<{ changed: []; close: [] }>();
const assistant = useAssistantName();
const hub = useHub(props.userId);
const dialogs = useDialogs();
const busy = ref("");

const CREATED_BY: Record<SkillVersionDetail["createdBy"], string> = {
  agent: `Written by ${assistant.value}`,
  reflection: `Fix from ${assistant.value}'s nightly review`,
  import: "Imported",
  owner: "Added by you",
  learned: "Learned from a source you gave",
};

/** Changed files start open. */
const openFiles = ref<Set<string>>(new Set());
watch(
  () => `${detail.value.name}@${detail.value.version}`,
  () => (openFiles.value = new Set(detail.value.diff.filter((f) => f.changed).map((f) => f.path))),
  { immediate: true },
);
const toggleFile = (path: string) => {
  const next = new Set(openFiles.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  openFiles.value = next;
};

/** Only a proposal is judged against the current version: that is what approving would change. */
const permissionsWiden = computed(() => {
  const p = detail.value.status === "proposed" ? detail.value.permissions : null;
  return Boolean(p && (p.addedHosts.length || p.addedSecrets.length));
});

async function act(kind: "approve" | "reject" | "retest" | "rollback") {
  const d = detail.value;
  if (kind === "approve" && permissionsWiden.value) {
    const p = d.permissions;
    const ok = await dialogs.confirm({
      title: `Approve ${d.name} v${d.version}?`,
      description: [
        p.addedHosts.length ? `Its scripts may send requests to: ${p.addedHosts.join(", ")}.` : "",
        p.addedSecrets.length ? `It uses these secrets (added to requests to the hosts you allowed on each): ${p.addedSecrets.join(", ")}.` : "",
      ].filter(Boolean).join(" "),
      confirmLabel: "Approve",
    });
    if (!ok) return;
  }
  busy.value = kind;
  try {
    if (kind === "approve") detail.value = await hub.approveSkill(d.name, d.version);
    else if (kind === "retest") detail.value = await hub.retestSkill(d.name, d.version);
    else if (kind === "rollback") detail.value = await hub.rollbackSkill(d.name, d.version);
    else {
      await hub.rejectSkill(d.name, d.version);
      detail.value = await hub.skillDetail(d.name, d.version);
    }
    if (kind === "approve") dialogs.ok("Approved", `${assistant.value} can use it from the next message in any chat.`);
    emit("changed");
  } catch (e) {
    dialogs.fail("That didn't work", errorText(e));
  } finally {
    busy.value = "";
  }
}

const json = (v: unknown) => (v === undefined ? "" : JSON.stringify(v));
</script>

<template>
  <!-- The card's grid sizes its column to the longest line unless told minmax(0, 1fr). -->
  <UPageCard variant="outline" class="min-w-0" :ui="{ container: 'lg:grid-cols-1 min-w-0', wrapper: 'min-w-0 w-full', body: 'min-w-0 w-full' }">
    <div class="flex items-start gap-3">
      <div class="flex-1 min-w-0">
        <p class="font-semibold text-highlighted">
          {{ detail.name }} <span class="text-muted font-normal">v{{ detail.version }}</span>
        </p>
        <p class="text-xs text-muted">
          {{ CREATED_BY[detail.createdBy] }} ·
          {{ dateTime(detail.createdAt) }}
          <template v-if="detail.comparedTo"> · compared with v{{ detail.comparedTo }} (current)</template>
          <template v-else-if="!detail.isCurrent"> · first version</template>
        </p>
        <p v-if="detail.note" class="text-sm mt-1 break-words">“{{ detail.note }}”</p>
      </div>
      <UBadge v-if="detail.isCurrent" label="Current" color="primary" variant="subtle" size="sm" />
      <UBadge :label="VERSION_STATUS[detail.status].label" :color="VERSION_STATUS[detail.status].color" variant="subtle" size="sm" />
      <IconButton icon="i-lucide-x" color="neutral" variant="ghost" size="sm" tip="Close" @click="emit('close')" />
    </div>

    <!-- Permissions -->
    <div class="text-sm flex flex-col gap-1">
      <p class="font-medium text-highlighted">Permissions</p>
      <p v-if="!detail.draft.allowedHosts.length" class="text-muted">No network access.</p>
      <p v-else>
        Network:
        <UBadge
          v-for="h in detail.draft.allowedHosts"
          :key="h"
          :label="h"
          :color="permissionsWiden && detail.permissions.addedHosts.includes(h) ? 'warning' : 'neutral'"
          variant="subtle"
          size="sm"
          class="mr-1"
        />
      </p>
      <p v-if="detail.draft.secrets.length">
        Secrets:
        <UBadge
          v-for="s in detail.draft.secrets"
          :key="s"
          :label="secretNames.has(s) ? s : `${s} (not added)`"
          :color="permissionsWiden && detail.permissions.addedSecrets.includes(s) ? 'warning' : 'neutral'"
          variant="subtle"
          size="sm"
          class="mr-1"
        />
      </p>
      <p v-if="detail.status === 'proposed' && (detail.permissions.removedHosts.length || detail.permissions.removedSecrets.length)" class="text-muted">
        No longer uses: {{ [...detail.permissions.removedHosts, ...detail.permissions.removedSecrets].join(", ") }}
      </p>
      <p v-if="permissionsWiden" class="text-warning text-xs">
        Highlighted: {{ detail.comparedTo ? "new compared with the current version" : "what approving allows" }}.
      </p>
    </div>

    <!-- Tests -->
    <div class="text-sm flex flex-col gap-1">
      <p class="font-medium text-highlighted">
        Tests
        <span v-if="detail.report" :class="detail.report.failed ? 'text-error' : 'text-success'">
          {{ detail.report.passed }} passed<template v-if="detail.report.failed">, {{ detail.report.failed }} failed</template>
        </span>
        <span v-else class="text-muted font-normal">none (instructions only)</span>
      </p>
      <div v-if="detail.report" class="flex flex-col gap-1">
        <div v-for="(r, i) in detail.report.results" :key="i" class="flex items-start gap-2 text-xs">
          <IconTip :name="r.pass ? 'i-lucide-check' : 'i-lucide-x'" :tip="r.pass ? 'Passed' : 'Failed'" :class="r.pass ? 'text-success' : 'text-error'" class="size-4 shrink-0" />
          <div class="min-w-0 flex-1">
            <span class="font-medium">{{ r.name }}</span>
            <span class="text-muted"> · {{ r.script }} · {{ r.ms }} ms</span>
            <p class="text-muted font-mono break-all whitespace-pre-wrap">
              in {{ json(detail.draft.fixtures[i]?.input) }}
              <template v-if="r.output !== undefined"> → {{ json(r.output) }}</template>
              <template v-if="r.error"> → error: {{ r.error }}</template>
            </p>
            <p v-if="r.reason" class="text-error">{{ r.reason }}</p>
          </div>
        </div>
      </div>
    </div>

    <UAlert
      v-if="detail.status === 'proposed' && detail.report?.withoutSecrets"
      color="info"
      variant="subtle"
      icon="i-lucide-key-round"
      title="Tested without your secrets"
      :description="`These tests ran before you had seen the code, so ${detail.draft.secrets.join(', ')} ${detail.draft.secrets.length === 1 ? 'was' : 'were'} left out, and tests that need ${detail.draft.secrets.length === 1 ? 'it' : 'them'} fail. Read the files below, then press “Run tests again” to test with your secrets.`"
    />

    <!-- Files -->
    <div class="flex flex-col gap-1">
      <p class="font-medium text-highlighted text-sm">Files</p>
      <div v-for="f in detail.diff" :key="f.path" class="border border-default rounded-md min-w-0">
        <button type="button" class="w-full flex items-center gap-2 px-3 py-1.5 text-sm text-left hover:bg-elevated" @click="toggleFile(f.path)">
          <UIcon :name="openFiles.has(f.path) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-4" />
          <span class="font-mono">{{ f.path }}</span>
          <UBadge v-if="detail.comparedTo && f.changed" label="changed" color="warning" variant="subtle" size="sm" />
        </button>
        <pre
          v-if="openFiles.has(f.path)"
          class="text-xs font-mono overflow-x-auto px-3 pb-2 max-h-96 overflow-y-auto"
        ><template v-for="(l, j) in f.lines" :key="j"><span :class="detail.comparedTo && l.op === '+' ? 'bg-success/10 text-success' : detail.comparedTo && l.op === '-' ? 'bg-error/10 text-error' : ''">{{ detail.comparedTo ? l.op : "" }} {{ l.text }}
</span></template></pre>
      </div>
    </div>

    <div class="flex flex-wrap gap-2">
      <template v-if="detail.status === 'proposed'">
        <UButton
          label="Approve"
          icon="i-lucide-check"
          :loading="busy === 'approve'"
          :disabled="Boolean(detail.report?.failed)"
          @click="act('approve')"
        />
        <UButton label="Reject" color="neutral" variant="outline" :loading="busy === 'reject'" @click="act('reject')" />
        <UButton v-if="detail.report" label="Run tests again" icon="i-lucide-refresh-cw" color="neutral" variant="ghost" :loading="busy === 'retest'" @click="act('retest')" />
      </template>
      <UButton
        v-else-if="detail.status === 'approved' && !detail.isCurrent"
        label="Make this the current version"
        icon="i-lucide-history"
        color="neutral"
        variant="outline"
        :loading="busy === 'rollback'"
        @click="act('rollback')"
      />
      <p v-if="detail.status === 'proposed' && detail.report?.failed" class="text-sm text-muted self-center">
        Tests must pass before it can be approved. {{ detail.report.withoutSecrets ? "Run them again first." : `Ask ${assistant} to fix it.` }}
      </p>
    </div>
  </UPageCard>
</template>
