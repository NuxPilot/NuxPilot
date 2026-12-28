<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { repeatText } from "@nuxpilot/shared";
import type { TaskInput, TaskView } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

const assistant = useAssistantName();

const props = defineProps<{ userId: string }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();

const tasks = ref<TaskView[]>([]);
const timezone = ref("UTC");
const loaded = ref(false);
const busy = ref("");
const expanded = ref<string | null>(null);

async function load() {
  try {
    [tasks.value, timezone.value] = await Promise.all([hub.listTasks(), hub.ownerTimezone()]);
  } catch (e) {
    dialogs.fail("Could not load tasks", errorText(e));
  } finally {
    loaded.value = true;
  }
}
onMounted(load);
// The hub broadcasts its state after every run (Main moves up), which is the cue to refresh.
watch(hub.chats, () => void load());

// ---- Timezone ---------------------------------------------------------------------------------

const zones = Intl.supportedValuesOf?.("timeZone") ?? [];
async function changeTimezone(tz: string) {
  if (!tz || tz === timezone.value) return;
  try {
    timezone.value = await hub.setTimezone(tz);
    dialogs.ok("Timezone saved", "New tasks use it. Existing tasks keep the zone they were made with.");
  } catch (e) {
    dialogs.fail("Could not save", errorText(e));
  }
}

// ---- The form ---------------------------------------------------------------------------------

type Frequency = "day" | "weekday" | "week" | "hours" | "minutes" | "once";
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
const DAY_ITEMS: { label: string; value: string }[] = DAYS.map((d) => ({ label: d.charAt(0).toUpperCase() + d.slice(1, 3), value: d }));
const DELIVER = DELIVER_OPTIONS;
const FREQUENCIES = [
  { label: "Once", value: "once" },
  { label: "Every day", value: "day" },
  { label: "Every weekday", value: "weekday" },
  { label: "Every week on…", value: "week" },
  { label: "Every few hours", value: "hours" },
  { label: "Every few minutes", value: "minutes" },
];

const editing = ref<string | null>(null);
const open = ref(false);
const form = reactive({
  title: "",
  kind: "task" as TaskView["kind"],
  body: "",
  frequency: "day" as Frequency,
  time: "08:00",
  days: ["monday"] as string[],
  every: 2,
  at: "",
  deliverTo: "auto",
});

const repeatPhrase = computed(() => {
  switch (form.frequency) {
    case "day":
      return `every day at ${form.time}`;
    case "weekday":
      return `every weekday at ${form.time}`;
    case "week":
      return form.days.length ? `every week on ${DAYS.filter((d) => form.days.includes(d)).join(",")} at ${form.time}` : "";
    case "hours":
      return `every ${form.every} hour${form.every === 1 ? "" : "s"}`;
    case "minutes":
      return `every ${form.every} minutes`;
    default:
      return "";
  }
});

function localInput(ms: number) {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The form back from a saved phrase ("every week on monday,friday at 07:30"). */
function fromRepeat(repeat: string) {
  const time = /at (\d{2}:\d{2})$/.exec(repeat)?.[1];
  if (time) form.time = time;
  if (repeat.startsWith("every day")) form.frequency = "day";
  else if (repeat.startsWith("every weekday")) form.frequency = "weekday";
  else if (repeat.startsWith("every week on")) {
    form.frequency = "week";
    form.days = repeat.replace(/^every week on /, "").replace(/ at .*$/, "").split(",");
  } else {
    const m = /^every (\d+) (hour|minute)/.exec(repeat);
    form.frequency = m?.[2] === "hour" ? "hours" : "minutes";
    form.every = Number(m?.[1] ?? 1);
  }
}

const card = ref<HTMLElement | null>(null);

/** The form is at the top of the page: go to it, as the button pressed may be far below. */
async function showForm() {
  open.value = true;
  await nextTick();
  card.value?.scrollIntoView({ block: "start" });
  card.value?.focus({ preventScroll: true });
}

/** Edit was chosen in a task's menu. A closing menu goes back to its button, so the form waits for that moment. */
let editChosen = false;
function onMenuClosed(e: Event) {
  if (!editChosen) return;
  editChosen = false;
  e.preventDefault();
  void showForm();
}

function startNew() {
  editing.value = null;
  Object.assign(form, { title: "", kind: "task", body: "", frequency: "day", time: "08:00", days: ["monday"], every: 2, at: localInput(Date.now() + 60 * 60_000), deliverTo: "auto" });
  void showForm();
}

function startEdit(t: TaskView) {
  editing.value = t.id;
  Object.assign(form, { title: t.title, kind: t.kind, body: t.body, deliverTo: t.deliverTo, at: t.at ? localInput(t.at) : localInput(Date.now() + 60 * 60_000) });
  if (t.repeat) fromRepeat(t.repeat);
  else form.frequency = "once";
  open.value = true;
  editChosen = true;
}

async function save() {
  const input: TaskInput = {
    title: form.title,
    kind: form.kind,
    body: form.body,
    deliverTo: form.deliverTo,
    ...(form.frequency === "once" ? { at: form.at } : { repeat: repeatPhrase.value }),
  };
  busy.value = "save";
  try {
    const t = editing.value ? await hub.updateTask(editing.value, input) : await hub.createTask(input);
    dialogs.ok(editing.value ? "Task updated" : "Task scheduled", t.nextRunText ? `Next run: ${t.nextRunText}` : undefined);
    open.value = false;
    await load();
  } catch (e) {
    dialogs.fail("Could not save", errorText(e));
  } finally {
    busy.value = "";
  }
}

// ---- Row actions ------------------------------------------------------------------------------

async function toggle(t: TaskView, enabled: boolean) {
  try {
    await hub.setTaskEnabled(t.id, enabled);
    await load();
  } catch (e) {
    dialogs.fail("Could not change", errorText(e));
  }
}

async function runNow(t: TaskView) {
  busy.value = t.id;
  try {
    await hub.runTaskNow(t.id);
    dialogs.ok("Running", t.kind === "task" ? "The result arrives in Main (and your chosen app) when it is done." : "The reminder is on its way.");
  } catch (e) {
    dialogs.fail("Could not run", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function remove(t: TaskView) {
  const ok = await dialogs.confirm({
    title: `Delete "${t.title}"?`,
    description: t.kind === "task" ? "Its schedule and the history of its past runs are deleted." : "The reminder will not be sent.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  await hub.deleteTask(t.id);
  await load();
}

const deliverLabel = (v: string) => DELIVER.find((d) => d.value === v)?.label ?? v;
const when = (t: TaskView) => {
  if (t.done) return "Done";
  const head = t.repeat ? repeatText(t.repeat).replace(/^every/, "Every") : "Once";
  if (!t.enabled) return `${head} · paused`;
  return t.nextRunText ? `${head} · next ${t.nextRunText}` : head;
};
const ran = (t: TaskView) => (t.lastRunAt ? dateTime(t.lastRunAt) : null);
</script>

<template>
  <UDashboardPanel id="tasks">
    <template #header>
      <UDashboardNavbar title="Tasks">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <UButton icon="i-lucide-plus" label="New" @click="startNew" />
        </template>
      </UDashboardNavbar>
      <UDashboardToolbar>
        <div class="flex flex-wrap items-center gap-2 text-sm text-muted">
          <span>Times are in</span>
          <USelectMenu
            :model-value="timezone"
            :items="zones"
            size="sm"
            class="w-56"
            aria-label="Your timezone"
            @update:model-value="changeTimezone($event as string)"
          />
        </div>
      </UDashboardToolbar>
    </template>

    <template #body>
      <div class="flex flex-col gap-4 max-w-3xl w-full mx-auto">
        <p class="text-sm text-muted">
          A <strong class="text-default">reminder</strong> is sent exactly as written at the time you choose. A
          <strong class="text-default">task</strong> is a job {{ assistant }} does by itself at that time (look things up, write a brief)
          and then sends you the result. Both arrive in the main chat, plus the messaging app picked under Settings → Channels.
        </p>
        <div v-if="open" ref="card" tabindex="-1" class="outline-none scroll-mt-4">
        <UPageCard :title="editing ? 'Edit task' : 'New task'" variant="subtle">
          <form class="flex flex-col gap-4" @submit.prevent="save">
            <URadioGroup
              v-model="form.kind"
              orientation="horizontal"
              variant="table"
              :items="[
                { label: 'Task', description: assistant + ' does this and sends you the result', value: 'task' },
                { label: 'Reminder', description: 'Sends you these words, nothing more', value: 'reminder' },
              ]"
            />
            <UFormField label="Title" required>
              <UInput v-model="form.title" :placeholder="form.kind === 'task' ? 'Morning AI brief' : 'Call Sam'" maxlength="80" class="w-full" />
            </UFormField>
            <UFormField
              :label="form.kind === 'task' ? 'What should ' + assistant + ' do?' : 'Reminder text'"
              :help="form.kind === 'task' ? 'Write it so it makes sense on its own later. ' + assistant + ' has web search, files and the browser, but nobody to ask.' : undefined"
              required
            >
              <UTextarea v-model="form.body" :rows="form.kind === 'task' ? 4 : 2" autoresize class="w-full" />
            </UFormField>

            <div class="flex flex-wrap items-end gap-3">
              <UFormField label="When">
                <USelect v-model="form.frequency" :items="FREQUENCIES" class="w-48" />
              </UFormField>
              <UFormField v-if="form.frequency === 'once'" :label="`Date and time (${timezone})`">
                <UInput v-model="form.at" type="datetime-local" />
              </UFormField>
              <UFormField v-if="['day', 'weekday', 'week'].includes(form.frequency)" label="At">
                <UInput v-model="form.time" type="time" class="w-32" />
              </UFormField>
              <UFormField v-if="form.frequency === 'hours' || form.frequency === 'minutes'" :label="form.frequency === 'hours' ? 'Hours' : 'Minutes (15 or more)'">
                <UInputNumber v-model="form.every" :min="form.frequency === 'hours' ? 1 : 15" :max="form.frequency === 'hours' ? 168 : 1440" class="w-32" />
              </UFormField>
            </div>
            <UCheckboxGroup
              v-if="form.frequency === 'week'"
              v-model="form.days"
              orientation="horizontal"
              :items="DAY_ITEMS"
            />

            <UFormField label="Also send to" help="Besides Main in the web app. Automatically uses the app you messaged from most recently.">
              <USelect v-model="form.deliverTo" :items="DELIVER" class="w-56" />
            </UFormField>

            <div class="flex gap-2">
              <UButton type="submit" :label="editing ? 'Save' : 'Schedule'" :loading="busy === 'save'" :disabled="!form.title.trim() || !form.body.trim()" />
              <UButton label="Cancel" color="neutral" variant="ghost" @click="open = false" />
            </div>
          </form>
        </UPageCard>
        </div>

        <UEmpty
          v-if="loaded && !tasks.length && !open"
          icon="i-lucide-alarm-clock"
          title="No tasks yet"
          :description="`Ask ${assistant} in any chat, for example “every weekday at 8, brief me on AI news” or “remind me at 5 to call Sam”, or add one here.`"
          :actions="[{ label: 'New task', icon: 'i-lucide-plus', onClick: startNew }]"
        />

        <UPageCard v-for="t in tasks" :key="t.id" variant="subtle" :class="(!t.enabled || t.done) && 'opacity-70'">
          <div class="flex items-start gap-3">
            <IconTip
              :name="t.kind === 'task' ? 'i-lucide-sparkles' : 'i-lucide-bell'"
              :tip="t.kind === 'task' ? `Task: ${assistant} carries it out and sends the result` : 'Reminder: sent as written'"
              class="size-5 text-muted mt-0.5"
            />
            <div class="flex-1 min-w-0">
              <p class="font-medium text-highlighted truncate">{{ t.title }}</p>
              <p class="text-xs text-muted">{{ when(t) }} · {{ deliverLabel(t.deliverTo) }}</p>
              <p class="text-sm text-muted mt-1 line-clamp-2">{{ t.body }}</p>
            </div>
            <USwitch v-if="!t.done" :model-value="t.enabled" aria-label="Active" @update:model-value="toggle(t, $event)" />
            <UDropdownMenu
              :content="{ onCloseAutoFocus: onMenuClosed }"
              :items="[
                { label: 'Run now', icon: 'i-lucide-play', onSelect: () => runNow(t) },
                { label: 'Edit', icon: 'i-lucide-pencil', onSelect: () => startEdit(t) },
                { label: 'Delete', icon: 'i-lucide-trash', color: 'error', onSelect: () => remove(t) },
              ]"
            >
              <IconButton icon="i-lucide-ellipsis-vertical" color="neutral" variant="ghost" size="sm" tip="Task actions" :loading="busy === t.id" />
            </UDropdownMenu>
          </div>
          <div v-if="t.lastRunAt" class="text-sm">
            <button type="button" class="flex items-center gap-2 text-xs text-muted hover:text-default" @click="expanded = expanded === t.id ? null : t.id">
              <UBadge
                :label="t.lastStatus === 'ok' ? 'Sent' : t.lastStatus === 'running' ? 'Running' : 'Failed'"
                :color="t.lastStatus === 'ok' ? 'success' : t.lastStatus === 'running' ? 'info' : 'error'"
                variant="subtle"
                size="sm"
              />
              Last run {{ ran(t) }}
              <UIcon v-if="t.lastResult" :name="expanded === t.id ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-3" />
            </button>
            <p v-if="expanded === t.id && t.lastResult" class="mt-2 whitespace-pre-wrap text-default">{{ t.lastResult }}</p>
          </div>
        </UPageCard>

        <ResearchSection :user-id="userId" class="pt-4" />
      </div>
    </template>
  </UDashboardPanel>
</template>
