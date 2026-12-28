<script setup lang="ts">
import type { TableColumn } from "@nuxt/ui";

definePageMeta({ title: "Usage" });

interface Period {
  usd: number;
  otherUsd: number;
  neurons: number;
  workersAiListUsd: number;
  workersAiBilledUsd: number;
  input: number;
  output: number;
  steps: number;
}
interface CloudflareUsage {
  accountId: string;
  fetchedAt: number;
  today: { neurons: number; billedUsd: number; byModel: { model: string; neurons: number }[] };
  month: { neurons: number; billedUsd: number; days: { date: string; neurons: number }[] };
  freePerDay: number;
}
interface Usage {
  today: Period;
  thisMonth: Period;
  workersAi: { freePerDay: number; usdPerThousand: number; resetsAt: string };
  byModel: { provider: string; model: string; usd: number; neurons: number; input: number; cached: number; output: number; calls: number }[];
  recent: { ts: string; agent: string; chatId: string | null; model: string; input: number; output: number; usd: number; neurons: number }[];
  budget: { dailyUsd: number | null; monthlyUsd: number | null; hardStop: boolean };
  cloudflare: { connected: boolean; usage: CloudflareUsage | null; error?: string; accountId?: string; hint?: string | null };
}

const dialogs = useDialogs();
const fresh = ref(false);
const { data: usage, refresh, status } = await useFetch<Usage>("/api/usage", { query: computed(() => (fresh.value ? { fresh: "1" } : {})) });
const budget = reactive({ dailyUsd: undefined as number | undefined, monthlyUsd: undefined as number | undefined, hardStop: true });
watch(usage, (u) => u && Object.assign(budget, { dailyUsd: u.budget.dailyUsd ?? undefined, monthlyUsd: u.budget.monthlyUsd ?? undefined, hardStop: u.budget.hardStop }), { immediate: true });

const usd = (n: number) => `$${Number(n).toFixed(n > 0 && n < 1 ? 4 : 2)}`;
const tokens = (n: number) => Intl.NumberFormat(undefined, { notation: "compact" }).format(Number(n));
const whole = (n: number) => Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(Number(n));
const numOrNull = (v: unknown) => (v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v));

/** What each kind of ledger row is, in plain words. */
const AGENT_LABEL: Record<string, string> = {
  chat: "Chat",
  research: "Research",
  reflection: "Nightly review",
  title: "Chat title",
  vision: "Photo description",
  learn: "Learning a skill",
  "settings-test": "Model test",
  "voice-input": "Mic (speech to text)",
  "voice-note": "Voice note",
  "voice-reply": "Voice reply",
  image: "Picture",
  "search-index": "Search index",
};

function periodSub(p: Period): string {
  const parts: string[] = [];
  if (p.workersAiListUsd > 0) {
    const free = p.workersAiListUsd - p.workersAiBilledUsd;
    parts.push(`Workers AI ${usd(p.workersAiListUsd)}${free > 0.00005 ? `, ${usd(free)} of it free` : ""}`);
  }
  if (p.otherUsd > 0) parts.push(`other providers ${usd(p.otherUsd)}`);
  parts.push(`${tokens(p.input)} in · ${tokens(p.output)} out · ${p.steps} calls`);
  return parts.join(" · ");
}

const cards = computed(() =>
  usage.value
    ? [
        { label: "Today (UTC)", value: usd(usage.value.today.usd), sub: periodSub(usage.value.today), cap: usage.value.budget.dailyUsd, spent: usage.value.today.usd },
        { label: "This month", value: usd(usage.value.thisMonth.usd), sub: periodSub(usage.value.thisMonth), cap: usage.value.budget.monthlyUsd, spent: usage.value.thisMonth.usd },
      ]
    : [],
);

/**
 * The free allowance card. With Cloudflare connected it shows the whole account's exact neurons
 * (other Workers share the allowance); otherwise NuxPilot's own estimate.
 */
const allowance = computed(() => {
  const u = usage.value;
  if (!u) return null;
  const exact = u.cloudflare.usage;
  const used = exact ? exact.today.neurons : u.today.neurons;
  const free = u.workersAi.freePerDay;
  const over = Math.max(0, used - free);
  const resets = new Date(u.workersAi.resetsAt);
  const hours = Math.max(0, (resets.getTime() - Date.now()) / 3_600_000);
  return {
    exact: !!exact,
    used,
    free,
    left: Math.max(0, free - used),
    over,
    overUsd: (over / 1000) * u.workersAi.usdPerThousand,
    percent: Math.min(100, (used / free) * 100),
    ours: u.today.neurons,
    resetsIn: hours >= 1 ? `${Math.floor(hours)} h ${Math.round((hours % 1) * 60)} min` : `${Math.round(hours * 60)} min`,
    resetsLocal: timeOnly(resets),
  };
});

type ModelRow = Usage["byModel"][number];
const modelColumns: TableColumn<ModelRow>[] = [
  { accessorKey: "model", header: "Model" },
  { accessorKey: "calls", header: "Calls" },
  { accessorKey: "input", header: "In", cell: ({ row }) => tokens(row.original.input) },
  { accessorKey: "cached", header: "Of it cached", cell: ({ row }) => (row.original.cached ? tokens(row.original.cached) : "–") },
  { accessorKey: "output", header: "Out", cell: ({ row }) => tokens(row.original.output) },
  { accessorKey: "neurons", header: "Neurons", cell: ({ row }) => (row.original.neurons ? whole(row.original.neurons) : "–") },
  { accessorKey: "usd", header: "List price", cell: ({ row }) => usd(row.original.usd) },
];
type RecentRow = Usage["recent"][number];
const recentColumns: TableColumn<RecentRow>[] = [
  { accessorKey: "ts", header: "When", cell: ({ row }) => dateTime(row.original.ts) },
  { accessorKey: "agent", header: "What", cell: ({ row }) => AGENT_LABEL[row.original.agent] ?? row.original.agent },
  { accessorKey: "model", header: "Model" },
  { accessorKey: "input", header: "Tokens", cell: ({ row }) => (row.original.input || row.original.output ? `${tokens(row.original.input)} / ${tokens(row.original.output)}` : "–") },
  { accessorKey: "neurons", header: "Neurons", cell: ({ row }) => (row.original.neurons ? whole(row.original.neurons) : "–") },
  { accessorKey: "usd", header: "List price", cell: ({ row }) => usd(row.original.usd) },
];

async function saveBudget() {
  try {
    await $fetch("/api/settings/budget", {
      method: "PUT",
      body: { dailyUsd: numOrNull(budget.dailyUsd), monthlyUsd: numOrNull(budget.monthlyUsd), hardStop: budget.hardStop },
    });
    dialogs.ok("Budget saved");
    await refresh();
  } catch (e) {
    dialogs.fail("Could not save the budget", errorText(e));
  }
}

// ---- Exact figures from Cloudflare (optional) ----
const cf = reactive({ open: false, accountId: "", token: "", busy: "" });

async function connectCloudflare() {
  cf.busy = "connect";
  try {
    await $fetch("/api/settings/cloudflare-usage", { method: "PUT", body: { accountId: cf.accountId, token: cf.token } });
    Object.assign(cf, { open: false, accountId: "", token: "" });
    dialogs.ok("Connected to Cloudflare", "The allowance above now shows your whole account's exact usage.");
    await refresh();
  } catch (e) {
    dialogs.fail("Could not connect", errorText(e));
  } finally {
    cf.busy = "";
  }
}

async function refreshCloudflare() {
  cf.busy = "refresh";
  fresh.value = true;
  try {
    await refresh();
  } finally {
    fresh.value = false;
    cf.busy = "";
  }
}

async function disconnectCloudflare() {
  const ok = await dialogs.confirm({
    title: "Disconnect Cloudflare?",
    description: "The token is deleted and the allowance goes back to NuxPilot's own estimate. You can also delete the token in the Cloudflare dashboard.",
    confirmLabel: "Disconnect",
    danger: true,
  });
  if (!ok) return;
  cf.busy = "disconnect";
  try {
    await $fetch("/api/settings/cloudflare-usage", { method: "DELETE" });
    await refresh();
  } catch (e) {
    dialogs.fail("Could not disconnect", errorText(e));
  } finally {
    cf.busy = "";
  }
}
</script>

<template>
  <UPageCard
    title="Usage"
    description="What NuxPilot has cost. Workers AI is priced from Cloudflare's own price list; other models use the prices you enter on the model. Workers AI inside the free daily allowance costs nothing and isn't counted. Check your providers for real bills."
    variant="naked"
  />

  <div class="grid sm:grid-cols-2 gap-4">
    <UPageCard v-for="c in cards" :key="c.label" variant="subtle">
      <p class="text-sm text-muted">{{ c.label }}</p>
      <p class="text-2xl font-semibold text-highlighted tabular-nums">{{ c.value }}</p>
      <p class="text-xs text-muted">{{ c.sub }}</p>
      <UProgress v-if="c.cap" :model-value="Math.min(100, (c.spent / c.cap) * 100)" size="sm" :color="c.spent >= c.cap ? 'error' : 'primary'" class="mt-2" />
      <p v-if="c.cap" class="text-xs text-muted mt-1">of {{ usd(c.cap) }} cap</p>
    </UPageCard>
  </div>

  <UPageCard v-if="allowance" title="Cloudflare Workers AI free allowance, today" variant="subtle" data-allowance>
    <template #description>
      Cloudflare gives every account {{ whole(allowance.free) }} neurons of Workers AI a day for free. After that, the Workers Paid plan
      bills {{ usd(usage!.workersAi.usdPerThousand) }} per 1,000 neurons and nothing stops working. DeepSeek, Claude, GPT and Gemini are billed by
      their providers instead, so they don't use this allowance.
    </template>
    <div class="flex items-baseline justify-between gap-3 flex-wrap">
      <p class="text-2xl font-semibold text-highlighted tabular-nums">
        {{ whole(allowance.used) }} <span class="text-base font-normal text-muted">of {{ whole(allowance.free) }} neurons</span>
      </p>
      <UBadge
        :label="allowance.exact ? 'Exact, whole account' : 'NuxPilot\'s estimate'"
        :color="allowance.exact ? 'success' : 'neutral'"
        variant="subtle"
        size="sm"
      />
    </div>
    <UProgress :model-value="allowance.percent" size="sm" :color="allowance.over ? 'warning' : 'primary'" />
    <p class="text-sm" :class="allowance.over ? 'text-warning' : 'text-muted'">
      <template v-if="allowance.over">
        The free allowance is used up: {{ whole(allowance.over) }} neurons over, about {{ usd(allowance.overUsd) }} billed today so far.
      </template>
      <template v-else>{{ whole(allowance.left) }} neurons left free today.</template>
      Resets in {{ allowance.resetsIn }} (midnight UTC, {{ allowance.resetsLocal }} your time).
    </p>
    <p v-if="allowance.exact" class="text-xs text-muted">
      NuxPilot's own share today: {{ whole(allowance.ours) }} neurons. The rest is other Workers on the same Cloudflare account.
    </p>
    <p v-else class="text-xs text-muted">
      Other apps on your Cloudflare account share this allowance, and NuxPilot can't see them. Connect Cloudflare below for exact figures.
    </p>
  </UPageCard>

  <UPageCard v-if="usage?.byModel.length" title="By model, this month" variant="subtle" :ui="{ container: 'p-0 sm:p-0 gap-y-0', wrapper: 'px-4 pt-4 pb-2' }">
    <UTable :data="usage.byModel" :columns="modelColumns" />
  </UPageCard>

  <UPageCard title="Budget" variant="subtle">
    <template #description>
      Caps in USD. They count what is actually billed: Workers AI inside the free daily allowance doesn't count. With the hard stop on,
      chats and scheduled tasks stop once a cap is reached.
    </template>
    <UForm :state="budget" class="flex flex-col gap-4" @submit="saveBudget">
      <div class="grid sm:grid-cols-2 gap-4">
        <UFormField label="Daily cap" hint="USD">
          <UInput v-model.number="budget.dailyUsd" type="number" min="0" step="0.01" placeholder="No cap" class="w-full" />
        </UFormField>
        <UFormField label="Monthly cap" hint="USD">
          <UInput v-model.number="budget.monthlyUsd" type="number" min="0" step="0.01" placeholder="No cap" class="w-full" />
        </UFormField>
      </div>
      <USwitch v-model="budget.hardStop" label="Stop chatting at the cap" />
      <div><UButton type="submit" label="Save budget" /></div>
    </UForm>
  </UPageCard>

  <UPageCard title="Exact figures from Cloudflare (optional)" variant="subtle" data-cloudflare-usage>
    <template #description>
      NuxPilot works out its Workers AI usage itself. For the exact figures for your whole Cloudflare account, including other apps that
      share the free allowance, give NuxPilot a read-only Cloudflare API token. It can only read analytics; it can't change anything.
    </template>

    <template v-if="usage?.cloudflare.connected">
      <div class="flex flex-wrap items-center gap-3 text-sm">
        <UBadge label="Connected" color="success" variant="subtle" size="sm" />
        <span class="text-muted">Account {{ usage.cloudflare.accountId }} · token ending {{ usage.cloudflare.hint }}</span>
        <span v-if="usage.cloudflare.usage" class="text-xs text-dimmed">updated {{ ago(usage.cloudflare.usage.fetchedAt) }}</span>
      </div>
      <UAlert v-if="usage.cloudflare.error" color="warning" variant="subtle" icon="i-lucide-triangle-alert" title="Couldn't read the latest figures" :description="usage.cloudflare.error" />
      <div v-if="usage.cloudflare.usage" class="grid sm:grid-cols-2 gap-4 text-sm">
        <div>
          <p class="text-muted">This month, whole account</p>
          <p class="text-lg font-semibold text-highlighted tabular-nums">{{ whole(usage.cloudflare.usage.month.neurons) }} neurons</p>
          <p class="text-xs text-muted">About {{ usd(usage.cloudflare.usage.month.billedUsd) }} billed beyond the daily free allowances</p>
        </div>
        <div v-if="usage.cloudflare.usage.today.byModel.length">
          <p class="text-muted mb-1">Today by model</p>
          <ul class="text-xs flex flex-col gap-0.5">
            <li v-for="m in usage.cloudflare.usage.today.byModel.slice(0, 6)" :key="m.model" class="flex justify-between gap-3">
              <span class="truncate">{{ m.model }}</span><span class="tabular-nums text-muted">{{ whole(m.neurons) }}</span>
            </li>
          </ul>
        </div>
      </div>
      <div class="flex flex-wrap gap-2">
        <UButton label="Refresh" icon="i-lucide-refresh-cw" size="sm" color="neutral" variant="outline" :loading="cf.busy === 'refresh' || status === 'pending'" @click="refreshCloudflare" />
        <UButton label="Replace token" size="sm" color="neutral" variant="ghost" @click="cf.open = !cf.open" />
        <UButton label="Disconnect" size="sm" color="neutral" variant="ghost" :loading="cf.busy === 'disconnect'" @click="disconnectCloudflare" />
      </div>
    </template>
    <div v-else>
      <UButton label="Connect Cloudflare" icon="i-lucide-link" size="sm" :variant="cf.open ? 'outline' : 'solid'" @click="cf.open = !cf.open" />
    </div>

    <form v-if="cf.open" class="flex flex-col gap-3" @submit.prevent="connectCloudflare">
      <ol class="text-sm text-muted list-decimal ps-5 flex flex-col gap-1">
        <li>
          In the Cloudflare dashboard, open
          <ULink to="https://dash.cloudflare.com/profile/api-tokens" external target="_blank" class="text-primary">My Profile → API Tokens</ULink>
          and press <strong>Create Token</strong>, then <strong>Create Custom Token</strong> (at the bottom).
        </li>
        <li>Name it <code>NuxPilot usage</code>.</li>
        <li>Under Permissions choose <strong>Account</strong> · <strong>Account Analytics</strong> · <strong>Read</strong>. Nothing else.</li>
        <li>Under Account Resources choose <strong>Include</strong> · your account.</li>
        <li>Press <strong>Continue to summary</strong>, then <strong>Create Token</strong>, and copy it.</li>
        <li>Your Account ID: on the dashboard's Account home, open the <strong>⋯</strong> menu next to your account's name and choose <strong>Copy account ID</strong>.</li>
      </ol>
      <UFormField label="Account ID" help="32 letters and numbers.">
        <UInput v-model="cf.accountId" autocomplete="off" placeholder="0123456789abcdef0123456789abcdef" class="w-full max-w-md font-mono" />
      </UFormField>
      <UFormField label="API token" help="Tested with Cloudflare before it's saved. Encrypted, and never shown again.">
        <UInput v-model="cf.token" type="password" autocomplete="off" class="w-full max-w-md" />
      </UFormField>
      <div>
        <UButton type="submit" label="Test and connect" :loading="cf.busy === 'connect'" :disabled="!cf.accountId.trim() || !cf.token.trim()" />
      </div>
    </form>
  </UPageCard>

  <UCollapsible v-if="usage?.recent.length">
    <UButton label="Recent model calls" icon="i-lucide-list" trailing-icon="i-lucide-chevron-down" color="neutral" variant="ghost" />
    <template #content>
      <UTable :data="usage.recent" :columns="recentColumns" class="mt-2" />
    </template>
  </UCollapsible>
</template>
