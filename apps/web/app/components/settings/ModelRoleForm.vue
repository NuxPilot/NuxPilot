<script setup lang="ts">
import { contextLabel, contextSizes, DEFAULT_CONTEXT, describeProfile, knownPrice, type Maker, makerInfo, MAKERS, providerLabel, type Route, sizeLabel } from "~/utils/model-catalog";
import ChatGptPlan from "~/components/settings/ChatGptPlan.client.vue";
import OwnServer from "~/components/settings/OwnServer.vue";
import type { ModelProfileView as Profile } from "~/utils/model-profile";

interface TestResult { ok: boolean; provider: string; model: string; ms: number; text?: string; error?: string; tools?: boolean; context?: number; graphics?: number }
interface AvailableModel { id: string; name: string; context?: number; images?: boolean; tools?: boolean; unfit?: string | null }

const dialogs = useDialogs();

const props = defineProps<{
  userId: string;
  role: string;
  /** What this role is for, shown above the form. */
  description: string;
  /** True for roles that may stay empty (backups, background, images): no "default" to reset to. */
  optional?: boolean;
  /** What happens when this optional role is empty, e.g. "Uses the chat model." */
  whenEmpty?: string;
  saved: Profile | null;
  /** Every saved profile: a key saved for one job can be used for the others. */
  profiles: Profile[];
  workersAiItems: { label: string; value: string; description: string }[];
  /** False on a self-hosted copy: nothing that goes through Cloudflare works there. */
  cloudflare: boolean;
  /** Fetches the saved profiles again. A prop, not an event, because saving has to wait for it. */
  reload: () => Promise<void>;
}>();
const saved = computed(() => props.saved);
/** Done once the form shows the new profile, which also clears the last test result. */
async function reloadProfiles() {
  await props.reload();
  await nextTick();
}

const busy = ref(false);
const testing = ref(false);
const test = ref<TestResult | null>(null);
const result = useTemplateRef<HTMLElement>("result");
const tested = computed(() => (test.value ? `${providerLabel(test.value.provider, props.saved?.vendor, test.value.model)}, ${test.value.model}` : ""));

const form = reactive({
  maker: "cloudflare" as Maker,
  route: "direct_byok" as Route,
  model: "",
  byokAlias: "",
  apiKey: "",
  maxOutputTokens: undefined as number | undefined,
  contextTokens: DEFAULT_CONTEXT,
  inputUsdPerMtok: undefined as number | undefined,
  outputUsdPerMtok: undefined as number | undefined,
});
/** The owner types the id instead of picking it. */
const manual = ref(false);

const info = computed(() => makerInfo(form.maker));
const direct = computed(() => form.maker !== "cloudflare" && form.route === "direct_byok");

/** Paid by the owner's ChatGPT subscription. */
const plan = computed(() => form.maker === "openai" && form.route === "chatgpt_plan");
/** The owner's own computer: LM Studio, Ollama and the like. */
const own = computed(() => form.maker === "own");

const makers = computed(() => (props.cloudflare ? MAKERS : MAKERS.filter((m) => m.value !== "cloudflare" && m.value !== "other")));
const routes = computed(() => [
  ...(form.maker === "other"
    ? []
    : [{ value: "direct_byok", label: `My own ${info.value.label} key`, description: `You pay ${info.value.label}. The key is encrypted and kept in NuxPilot.` }]),
  ...(form.maker === "openai" ? [{ value: "chatgpt_plan", label: "My ChatGPT plan", description: "Needs ChatGPT Plus or Pro; a free account doesn't work. Uses your plan's allowance, with no API key." }] : []),
  ...(props.cloudflare ? [
    { value: "gateway_catalog", label: "Cloudflare credits", description: "No other account needed. Buy credits in the Cloudflare dashboard: AI → AI Gateway → Credits." },
    { value: "gateway_byok", label: "A key I stored in Cloudflare", description: "For a key you added in the Cloudflare dashboard: AI → AI Gateway → Provider keys." },
  ] : []),
]);

/** The key already saved for this maker, here or on another tab. */
const savedKey = computed(() => {
  const withKey = props.profiles.filter((p) => p.keyHint && p.vendor === form.maker);
  return withKey.find((p) => p.role === props.role) ?? withKey[0] ?? null;
});

// ---- The models this key can use, from the maker itself --------------------------------------
const available = ref<AvailableModel[]>([]);
const loadingModels = ref(false);
const listError = ref("");
let request = 0;
/** Gets the models of the ChatGPT plan or the own server. Null until one is connected. */
let listConnected: (() => Promise<AvailableModel[]>) | null = null;
function connectionChanged(list: typeof listConnected) {
  listConnected = list;
  void loadModels();
}

async function loadModels() {
  const mine = ++request;
  available.value = [];
  listError.value = "";
  loadingModels.value = false;
  const list = plan.value || own.value ? listConnected : null;
  if (!list && (!direct.value || (!form.apiKey.trim() && !savedKey.value))) return;
  loadingModels.value = true;
  try {
    if (list) {
      const models = await list();
      if (mine === request) available.value = models;
      return;
    }
    const { models } = await $fetch<{ models: AvailableModel[] }>("/api/settings/models/available", {
      method: "POST",
      body: { role: props.role, vendor: form.maker, apiKey: form.apiKey.trim() || null },
    });
    if (mine === request) available.value = models;
  } catch (e) {
    if (mine === request) listError.value = errorText(e);
  } finally {
    if (mine === request) loadingModels.value = false;
  }
}

let typing: ReturnType<typeof setTimeout> | undefined;
/** Pasting a key loads its models; the pause avoids asking with a half-typed one. */
function keyChanged() {
  clearTimeout(typing);
  typing = setTimeout(loadModels, 700);
}
onMounted(loadModels);
onBeforeUnmount(() => {
  clearTimeout(typing);
  request++;
});

const items = computed(() => {
  let list: { label: string; value: string; description?: string; disabled?: boolean }[];
  if (form.maker === "cloudflare") list = props.workersAiItems;
  else if (!direct.value && !plan.value && !own.value) list = info.value.gateway.map((m) => ({ label: m.name, value: m.id, description: m.id }));
  else {
    list = available.value
      .filter((m) => props.role !== "vision" || m.images !== false || own.value)
      .map((m) => ({
        label: m.name,
        value: m.id,
        disabled: !!m.unfit,
        description: m.unfit || [
          m.name === m.id ? "" : m.id,
          m.context ? `${own.value ? sizeLabel(m.context) : contextLabel(m.context)} tokens of context` : "",
          m.images === true ? "sees pictures" : m.images === false ? "can't see pictures" : "",
        ].filter(Boolean).join(" · "),
      }));
  }
  // The current model stays visible even when the list doesn't have it.
  return form.model && !list.some((i) => i.value === form.model) ? [{ label: form.model, value: form.model }, ...list] : list;
});
const canPick = computed(() => form.maker !== "other" && (direct.value || plan.value || own.value ? available.value.length > 0 : items.value.length > 0));
const typeId = computed(() => manual.value || form.maker === "other" || (form.maker === "cloudflare" && !props.workersAiItems.length));
const blind = computed(() => props.role === "chat" && available.value.find((m) => m.id === form.model)?.images === false);

function fillPrices() {
  const price = knownPrice(form.maker, form.route, form.model);
  form.inputUsdPerMtok = price?.input;
  form.outputUsdPerMtok = price?.output;
}
/** The largest size the chosen model can take, when its server says. */
const mostContext = computed(() => available.value.find((m) => m.id === form.model)?.context);
const contextItems = computed(() => contextSizes(mostContext.value, form.contextTokens).map((n) => ({ label: `${sizeLabel(n)} tokens${n === DEFAULT_CONTEXT ? " (recommended)" : ""}`, value: n })));
function pickModel(id: string) {
  form.model = id;
  if (own.value && mostContext.value && form.contextTokens > mostContext.value) form.contextTokens = mostContext.value;
  fillPrices();
}

/** Another maker or way to pay: a different set of models, so start that part again. */
function sourceChanged() {
  if (form.route !== "chatgpt_plan" && form.route !== "own_server") listConnected = null;
  if (form.maker === "other" && form.route === "direct_byok") form.route = "gateway_catalog";
  const p = saved.value;
  const s = p && describeProfile(p);
  const same = p && s && s.maker === form.maker && (s.route === form.route || form.maker === "cloudflare");
  form.model = same ? p.model : "";
  form.inputUsdPerMtok = (same && p.inputUsdPerMtok) || undefined;
  form.outputUsdPerMtok = (same && p.outputUsdPerMtok) || undefined;
  form.apiKey = "";
  manual.value = false;
  clearTimeout(typing);
  void loadModels();
}
function pickMaker(maker: Maker) {
  form.maker = maker;
  form.route = maker === "own" ? "own_server" : "direct_byok";
  sourceChanged();
}
function pickRoute(route: Route) {
  form.route = route;
  sourceChanged();
}

/** Self-hosted: leave a choice that needs Cloudflare (nothing saved yet, or a restored backup). */
function onlyWhatWorks() {
  if (props.cloudflare) return;
  if (!makers.value.some((m) => m.value === form.maker)) pickMaker("deepseek");
  else if (!own.value && !routes.value.some((r) => r.value === form.route)) pickRoute("direct_byok");
}

watch(
  saved,
  (p, before) => {
    test.value = null;
    manual.value = false;
    Object.assign(form, p ? describeProfile(p) : { maker: "cloudflare", route: "direct_byok" }, {
      model: p?.model ?? "",
      byokAlias: p?.byokAlias ?? "",
      apiKey: "",
      maxOutputTokens: p?.maxOutputTokens ?? undefined,
      contextTokens: (p?.provider === "own_server" && p.contextTokens) || DEFAULT_CONTEXT,
      inputUsdPerMtok: p?.inputUsdPerMtok ?? undefined,
      outputUsdPerMtok: p?.outputUsdPerMtok ?? undefined,
    });
    if (before !== undefined) void loadModels();
    onlyWhatWorks();
  },
  { immediate: true },
);
// The page learns this a moment after it opens.
watch(() => props.cloudflare, onlyWhatWorks);

const priceNote = computed(() => {
  if (plan.value) return "Your ChatGPT subscription covers it, so it doesn't count towards your spending cap.";
  if (own.value) return "It runs on your own server, so it costs nothing per message and doesn't count towards your spending cap.";
  if (form.maker === "cloudflare") return "Prices come from Cloudflare automatically.";
  const { inputUsdPerMtok: i, outputUsdPerMtok: o } = form;
  if (numOrNull(i) == null && numOrNull(o) == null) return "No price set, so the spending cap can't count this model. Add one under Advanced.";
  return `Counted at $${numOrNull(i) ?? 0} in and $${numOrNull(o) ?? 0} out per million tokens for your spending cap.`;
});
const numOrNull = (v: unknown) => (v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v));

async function saveModel() {
  if (!form.model.trim()) {
    dialogs.fail("Choose a model first", direct.value && !available.value.length ? "Paste your API key and the models it can use appear in the list." : own.value && !available.value.length ? "Connect your server and its models appear in the list." : undefined);
    return;
  }
  busy.value = true;
  test.value = null;
  try {
    await $fetch(`/api/settings/models/${props.role}`, {
      method: "PUT",
      body: {
        provider: form.maker === "cloudflare" ? "workers_ai" : form.route,
        model: form.model,
        vendor: direct.value ? form.maker : null,
        byokAlias: form.maker !== "cloudflare" && form.route === "gateway_byok" ? form.byokAlias : null,
        apiKey: direct.value && form.apiKey ? form.apiKey : null,
        maxOutputTokens: plan.value ? null : numOrNull(form.maxOutputTokens),
        // Chats longer than this are summarised instead of failing.
        contextTokens: own.value ? form.contextTokens : (available.value.find((m) => m.id === form.model)?.context ?? (saved.value?.model === form.model ? saved.value.contextTokens : null)),
        inputUsdPerMtok: numOrNull(form.inputUsdPerMtok),
        outputUsdPerMtok: numOrNull(form.outputUsdPerMtok),
      },
    });
    form.apiKey = "";
    await reloadProfiles();
    dialogs.ok("Model saved", "Testing it now…");
    await runTest();
  } catch (e) {
    dialogs.fail("Could not save the model", errorText(e));
  } finally {
    busy.value = false;
  }
}

/** Without a default to go back to, the model is simply removed. */
const removes = computed(() => props.optional || !props.cloudflare);

async function resetModel() {
  const ok = await dialogs.confirm({
    title: removes.value ? "Remove this model?" : "Reset to the default model?",
    description: `${props.optional ? props.whenEmpty ?? "" : props.cloudflare ? "Chats go back to the built-in Workers AI model." : "Chats stop working until you choose another one."} Any API key stored for this model is deleted.`,
    confirmLabel: removes.value ? "Remove" : "Reset",
    danger: true,
  });
  if (!ok) return;
  await $fetch(`/api/settings/models/${props.role}`, { method: "DELETE" });
  await reloadProfiles();
  dialogs.ok(removes.value ? "Removed" : "Reset to the default model");
}

/** What the test of an own server found. A model that writes tool calls as text answers, but can't do much. */
const verdict = computed(() => {
  const t = test.value;
  if (!t) return null;
  if (!t.ok) return { color: "error" as const, icon: "i-lucide-circle-x", title: "The model did not answer", text: `${tested.value}: ${t.error}` };
  if (t.context === undefined) return { color: "success" as const, icon: "i-lucide-circle-check", title: `Working · ${t.ms} ms`, text: `${tested.value} replied “${t.text}”` };
  const slow = t.graphics !== undefined && t.graphics < 95 ? ` Only ${t.graphics}% of it fits on the graphics card, so it will be slow. A smaller model or context size helps.` : "";
  const size = `${tested.value}, with ${sizeLabel(t.context)} tokens of context.`;
  if (t.tools === false) {
    return { color: "warning" as const, icon: "i-lucide-triangle-alert", title: "It answers, but didn't use a tool", text: `${size} The test asked it to use a simple tool, and it didn't. Small models can be hit and miss, so test again; if it keeps failing, choose another model. Memory, files, tasks and search depend on tools.${slow}` };
  }
  return { color: slow ? ("warning" as const) : ("success" as const), icon: slow ? "i-lucide-triangle-alert" : "i-lucide-circle-check", title: `Working · ${t.ms} ms`, text: `${size}${t.tools ? " It used a tool correctly." : ""}${slow}` };
});

async function runTest() {
  testing.value = true;
  try {
    test.value = await $fetch<TestResult>(`/api/settings/models/${props.role}/test`, { method: "POST" });
  } catch (e) {
    dialogs.fail("Test failed", errorText(e));
  } finally {
    testing.value = false;
  }
  // The box is under the form, often below the part of the page in view.
  await nextTick();
  result.value?.scrollIntoView({ block: "nearest" });
}
</script>

<template>
  <UPageCard :description="description" variant="naked" orientation="horizontal" class="mb-2">
    <UBadge
      :label="saved ? `${saved.model}` : removes ? 'Not set' : 'Built-in default'"
      :icon="saved?.keyHint ? 'i-lucide-key-round' : 'i-lucide-cpu'"
      color="neutral"
      variant="subtle"
      class="lg:ms-auto"
    />
  </UPageCard>

  <UPageCard variant="subtle">
    <UForm :state="form" class="flex flex-col gap-5" @submit="saveModel">
      <URadioGroup
        :model-value="form.maker"
        legend="Whose model?"
        :items="makers"
        variant="card"
        indicator="hidden"
        :ui="{ fieldset: 'grid grid-cols-2 sm:grid-cols-3 gap-2', item: 'w-full' }"
        data-model-maker
        @update:model-value="(v: unknown) => pickMaker(v as Maker)"
      />
      <URadioGroup
        v-if="form.maker !== 'cloudflare' && !own"
        :model-value="form.route"
        legend="How do you pay for it?"
        :items="routes"
        @update:model-value="(v: unknown) => pickRoute(v as Route)"
      />

      <ChatGptPlan v-if="plan" :user-id="userId" @change="connectionChanged" />
      <OwnServer v-if="own" :role="role" :cloudflare="cloudflare" @change="connectionChanged" />
      <UFormField v-if="direct" label="API key" :required="!savedKey">
        <UInput
          v-model="form.apiKey"
          type="password"
          autocomplete="off"
          :placeholder="savedKey ? `Saved (${savedKey.keyHint}); leave empty to use it` : 'Paste your key'"
          :required="!savedKey"
          class="w-full"
          @update:model-value="keyChanged"
        />
        <template #help>
          Get one at <ULink :to="info.keyUrl" external target="_blank" class="text-primary">{{ info.keySite }}</ULink>.
          It's encrypted when you save and never shown again.
        </template>
      </UFormField>
      <UFormField v-if="form.maker !== 'cloudflare' && form.route === 'gateway_byok'" label="Key alias" help="The name you gave the key under AI → AI Gateway → Provider keys (often “default”)." required>
        <UInput v-model="form.byokAlias" placeholder="default" class="w-full" required />
      </UFormField>

      <UFormField label="Model" required :error="listError || undefined">
        <div class="flex flex-col gap-2">
          <UInput
            v-if="typeId"
            :model-value="form.model"
            :placeholder="form.maker === 'cloudflare' ? '@cf/…' : direct || plan || own ? 'The model id' : 'maker/model'"
            class="w-full"
            aria-label="Model id"
            @update:model-value="(v: unknown) => pickModel(String(v ?? '').trim())"
          />
          <USelectMenu
            v-else
            :model-value="form.model || undefined"
            :items="items"
            value-key="value"
            :loading="loadingModels"
            :disabled="!canPick"
            :placeholder="loadingModels ? own ? 'Loading your server’s models…' : 'Loading the models your key can use…' : canPick ? 'Choose a model…' : own ? 'Connect your server to see its models' : plan ? 'Connect ChatGPT to see its models' : 'Paste your key to see its models'"
            :search-input="{ placeholder: 'Search models…' }"
            :filter-fields="['label', 'value', 'description']"
            class="w-full"
            aria-label="Model"
            data-model-picker
            @update:model-value="(v: unknown) => pickModel(String(v ?? ''))"
          />
          <div v-if="form.maker !== 'other'" class="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            <UButton
              :label="manual ? 'Pick from the list' : 'Not in the list? Type its id'"
              variant="link"
              size="xs"
              class="p-0"
              @click="manual = !manual"
            />
            <UButton v-if="listError" label="Try again" variant="link" size="xs" class="p-0" @click="loadModels" />
          </div>
          <p v-if="blind" class="text-xs text-muted">This model can't see pictures. To send it photos, also set a model on the Images tab.</p>
        </div>
      </UFormField>

      <UFormField v-if="own" label="Context size" help="How much of a chat the model takes in at once. More needs more graphics memory. Longer chats are summarised to fit.">
        <USelect v-model="form.contextTokens" :items="contextItems" value-key="value" class="w-full sm:w-64" aria-label="Context size" />
      </UFormField>

      <UCollapsible v-if="!plan">
        <UButton label="Advanced" color="neutral" variant="ghost" size="sm" trailing-icon="i-lucide-chevron-down" class="-ms-2.5" />
        <template #content>
          <div class="grid sm:grid-cols-3 gap-4 pt-3">
            <UFormField label="Max output tokens" hint="Optional">
              <UInput v-model.number="form.maxOutputTokens" type="number" min="1" class="w-full" />
            </UFormField>
            <template v-if="form.maker !== 'cloudflare' && !own">
              <UFormField label="Input price" hint="USD / 1M tokens">
                <UInput v-model.number="form.inputUsdPerMtok" type="number" min="0" step="any" class="w-full" />
              </UFormField>
              <UFormField label="Output price" hint="USD / 1M tokens">
                <UInput v-model.number="form.outputUsdPerMtok" type="number" min="0" step="any" class="w-full" />
              </UFormField>
            </template>
          </div>
          <p v-if="form.maker !== 'cloudflare' && !own" class="text-xs text-muted pt-2">
            Known prices are filled in when you pick a model. They can change, so check your provider's pricing page.
            With your own key, input the provider had cached is counted at its lower cached price for models NuxPilot knows.
            <template v-if="form.maker === 'deepseek' && direct">DeepSeek costs half as much outside its peak hours, so real spend is usually lower.</template>
          </p>
        </template>
      </UCollapsible>
      <p v-if="form.model" class="text-xs text-muted -mt-2">{{ priceNote }}</p>

      <div class="flex flex-wrap gap-2">
        <UButton type="submit" label="Save and test" :loading="busy" />
        <UButton v-if="saved || !optional" label="Test current" color="neutral" variant="outline" :loading="testing" :disabled="busy" @click="runTest" />
        <UButton v-if="saved" :label="removes ? 'Remove' : 'Reset to default'" color="neutral" variant="ghost" :disabled="busy" @click="resetModel" />
      </div>
    </UForm>
  </UPageCard>

  <div v-if="verdict" ref="result" class="scroll-my-6">
  <UAlert
    :color="verdict.color"
    variant="subtle"
    :icon="verdict.icon"
    :title="verdict.title"
    :description="verdict.text"
  />
  </div>
</template>
