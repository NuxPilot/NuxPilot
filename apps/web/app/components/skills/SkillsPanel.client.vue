<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import type { SkillSummary, SkillVersionDetail } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";
import type { ToolSecret } from "~/utils/tool-secret";

const assistant = useAssistantName();

const props = defineProps<{ userId: string }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();

const skills = ref<SkillSummary[]>([]);
const secrets = ref<ToolSecret[]>([]);
const loaded = ref(false);
const busy = ref("");

async function load() {
  try {
    const [s, k] = await Promise.all([hub.listSkills(), $fetch<ToolSecret[]>("/api/skills/secrets")]);
    skills.value = s;
    secrets.value = k;
  } catch (e) {
    dialogs.fail("Could not load skills", errorText(e));
  } finally {
    loaded.value = true;
  }
}
onMounted(load);
// A proposal from a chat refreshes the hub's state broadcast: the cue to reload.
watch(hub.chats, () => void load());

const secretNames = computed(() => new Set(secrets.value.map((s) => s.name)));
const missingSecrets = (s: SkillSummary) => s.secrets.filter((n) => !secretNames.value.has(n));

const STATUS: Record<SkillSummary["status"], { label: string; color: "success" | "neutral" | "warning" }> = {
  active: { label: "Active", color: "success" },
  disabled: { label: "Off", color: "neutral" },
  pending: { label: "Not approved yet", color: "warning" },
};

// ---- Review ---------------------------------------------------------------------------------

const detail = ref<SkillVersionDetail | null>(null);
async function review(name: string, version: number) {
  busy.value = `open:${name}`;
  try {
    detail.value = await hub.skillDetail(name, version);
  } catch (e) {
    dialogs.fail("Could not open it", errorText(e));
  } finally {
    busy.value = "";
  }
}
const close = () => (detail.value = null);

async function toggle(s: SkillSummary, enabled: boolean) {
  try {
    await hub.setSkillEnabled(s.name, enabled);
    await load();
  } catch (e) {
    dialogs.fail("Could not change it", errorText(e));
  }
}

async function remove(s: SkillSummary) {
  const ok = await dialogs.confirm({
    title: `Delete ${s.name}?`,
    description: "Every version goes. Chats stop using it at once.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  await hub.deleteSkill(s.name);
  if (detail.value?.name === s.name) close();
  await load();
}

// ---- Import ---------------------------------------------------------------------------------

const importForm = reactive({ open: false, markdown: "" });
async function doImport() {
  busy.value = "import";
  try {
    const d = await hub.importSkill(importForm.markdown);
    Object.assign(importForm, { open: false, markdown: "" });
    await load();
    dialogs.ok(`Imported ${d.name}`, `It is active. Only its instructions were imported; ask ${assistant.value} if it needs scripts.`);
  } catch (e) {
    dialogs.fail("Could not import", errorText(e));
  } finally {
    busy.value = "";
  }
}

const secretsCard = useTemplateRef("secretsCard");
/** A skill names a secret it needs: start the form with that name and the skill's hosts. */
const addMissing = (s: SkillSummary, name: string) => secretsCard.value?.newSecret(name, s.allowedHosts);
</script>

<template>
  <UDashboardPanel id="skills">
    <template #header>
      <UDashboardNavbar title="Skills">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <UButton icon="i-lucide-file-down" label="Import SKILL.md" color="neutral" variant="outline" @click="importForm.open = !importForm.open" />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="flex flex-col gap-4 max-w-4xl w-full min-w-0 mx-auto">
        <p class="text-sm text-muted">
          Skills are instructions, and optionally small scripts, that {{ assistant }} writes for jobs that come up again. Each version is
          tested in a sandbox and does nothing until you approve it here. Scripts reach only the hosts listed on the skill.
          You can also ask {{ assistant }} to learn a skill from a web page, a PDF or a GitHub repository, for example
          “learn a skill from https://github.com/owner/repo”. It waits here for you too.
        </p>

        <UPageCard v-if="importForm.open" title="Import a skill" description="Paste a SKILL.md (Agent Skills format). Only the instructions are imported." variant="subtle">
          <form class="flex flex-col gap-3" @submit.prevent="doImport">
            <UTextarea v-model="importForm.markdown" :rows="10" autoresize class="w-full font-mono text-xs" placeholder="---&#10;name: my-skill&#10;description: What it does and when to use it.&#10;---&#10;&#10;Instructions…" />
            <div class="flex gap-2">
              <UButton type="submit" label="Import" :loading="busy === 'import'" :disabled="!importForm.markdown.trim()" />
              <UButton label="Cancel" color="neutral" variant="ghost" @click="importForm.open = false" />
            </div>
          </form>
        </UPageCard>

        <!-- Review of one version -->
        <SkillReview v-if="detail" v-model="detail" :user-id="userId" :secret-names="secretNames" @changed="load" @close="close" />

        <UEmpty
          v-if="loaded && !skills.length && !importForm.open"
          icon="i-lucide-hammer"
          title="No skills yet"
          :description="`Ask ${assistant} in a chat, for example “write a skill that converts currencies with the Frankfurter API”, then review it here.`"
        />

        <UPageCard v-for="s in skills" :key="s.name" variant="subtle" :class="s.status === 'disabled' && 'opacity-70'">
          <div class="flex items-start gap-3">
            <UIcon name="i-lucide-hammer" class="size-5 text-muted mt-0.5" />
            <div class="flex-1 min-w-0">
              <p class="font-medium text-highlighted">
                {{ s.name }}
                <span v-if="s.currentVersion" class="text-muted font-normal text-sm">v{{ s.currentVersion }}</span>
              </p>
              <p class="text-sm text-muted line-clamp-2">{{ s.description }}</p>
              <div class="flex flex-wrap items-center gap-1 mt-1 text-xs text-muted">
                <span v-if="s.scripts.length">{{ s.scripts.length }} script{{ s.scripts.length === 1 ? "" : "s" }} ·</span>
                <span>{{ s.allowedHosts.length ? s.allowedHosts.join(", ") : "no network" }}</span>
              </div>
              <div v-if="missingSecrets(s).length" class="flex flex-wrap items-center gap-2 mt-2 text-xs">
                <UIcon name="i-lucide-key-round" class="size-4 text-warning" />
                <span>Needs</span>
                <UButton
                  v-for="n in missingSecrets(s)"
                  :key="n"
                  :label="`Add ${n}`"
                  size="xs"
                  color="warning"
                  variant="soft"
                  @click="addMissing(s, n)"
                />
              </div>
              <div v-if="s.pending" class="flex items-center gap-2 mt-2">
                <UBadge :label="`v${s.pending.version} waiting for review`" color="warning" variant="subtle" size="sm" />
                <span class="text-xs" :class="s.pending.failed ? 'text-error' : 'text-muted'">
                  {{ s.pending.passed }} passed<template v-if="s.pending.failed">, {{ s.pending.failed }} failed</template>
                </span>
                <UButton label="Review" size="xs" :loading="busy === `open:${s.name}`" @click="review(s.name, s.pending.version)" />
              </div>
            </div>
            <UBadge :label="STATUS[s.status].label" :color="STATUS[s.status].color" variant="subtle" size="sm" />
            <USwitch v-if="s.status !== 'pending'" :model-value="s.status === 'active'" aria-label="Active" @update:model-value="toggle(s, $event)" />
            <UDropdownMenu
              :items="[
                s.versions.map((v) => ({
                  label: `v${v.version} · ${VERSION_STATUS[v.status].label}${v.version === s.currentVersion ? ' · current' : ''}`,
                  icon: 'i-lucide-file-code',
                  onSelect: () => review(s.name, v.version),
                })),
                [{ label: 'Delete', icon: 'i-lucide-trash', color: 'error', onSelect: () => remove(s) }],
              ]"
            >
              <IconButton icon="i-lucide-ellipsis-vertical" color="neutral" variant="ghost" size="sm" tip="Versions and actions" />
            </UDropdownMenu>
          </div>
        </UPageCard>

        <SkillSecrets ref="secretsCard" :secrets="secrets" :loaded="loaded" @changed="load" />
      </div>
    </template>
  </UDashboardPanel>
</template>
