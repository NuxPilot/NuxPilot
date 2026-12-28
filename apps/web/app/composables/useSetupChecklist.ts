import { useHub } from "./useHub";
import { searchLevels, type SearchLevelView } from "./useWebSearchLevels";

export interface ChecklistItem {
  id: string;
  title: string;
  /** What it is and why, in one or two plain sentences. */
  why: string;
  /** Shown when done: what is set now. */
  doneText?: string;
  done: boolean;
  /** Optional steps never count against "getting started is finished". */
  optional?: boolean;
  /** Works as it is, so it shows which level is in use instead of done or not. */
  levels?: SearchLevelView[];
  to: string;
  action: string;
}

/**
 * The owner's setup at a glance: what's done and what's missing, each with a link to fix it.
 * Runs in the browser (passkeys come from better-auth's client; channels from the hub).
 */
export function useSetupChecklist(userId: string) {
  const hub = useHub(userId);
  const assistant = useAssistantName();
  const items = ref<ChecklistItem[]>([]);
  const loading = ref(true);

  async function load() {
    loading.value = true;
    const settled = <T>(p: Promise<T>) => p.then((v) => v, () => null);
    const [models, passkeys, usage, channels, tz, memory, search] = await Promise.all([
      settled($fetch<{ profiles: { role: string; model: string }[] }>("/api/settings/models")),
      settled(authClient.passkey.listUserPasskeys().then((r) => r.data ?? [])),
      settled($fetch<{ budget: { dailyUsd: number | null; monthlyUsd: number | null } }>("/api/usage")),
      settled(hub.channelsOverview()),
      settled(hub.ownerTimezone()),
      settled($fetch<Record<"instructions" | "memory", { content: string }>>("/api/settings/memory")),
      settled(hub.webSearchStatus(false)),
    ]);
    const chat = models?.profiles.find((p) => p.role === "chat");
    const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const budget = usage?.budget;
    const linked = channels?.identities ?? [];
    const name = assistant.value;
    items.value = [
      {
        id: "model",
        title: "Choose a model",
        why: `${name} already works on a free Cloudflare model. A stronger model (DeepSeek, Claude, GPT, Gemini) gives much better answers and tool use.`,
        doneText: chat ? `Using ${chat.model}.` : undefined,
        done: Boolean(chat),
        to: "/settings",
        action: "Choose a model",
      },
      {
        id: "passkey",
        title: "Add a passkey",
        why: "Sign in with your fingerprint, face or device PIN instead of a password. Safer and quicker.",
        doneText: passkeys ? `${passkeys.length} passkey${passkeys.length === 1 ? "" : "s"} added.` : undefined,
        done: Boolean(passkeys?.length),
        to: "/settings/security",
        action: "Add a passkey",
      },
      {
        id: "budget",
        title: "Set a spending cap",
        why: "A daily or monthly limit in dollars, so a runaway task can never run up a surprise bill.",
        doneText: budget
          ? [budget.dailyUsd != null && `$${budget.dailyUsd} a day`, budget.monthlyUsd != null && `$${budget.monthlyUsd} a month`].filter(Boolean).join(", ") + "."
          : undefined,
        done: Boolean(budget && (budget.dailyUsd != null || budget.monthlyUsd != null)),
        to: "/settings/usage",
        action: "Set a cap",
      },
      {
        id: "timezone",
        title: "Check your timezone",
        why: `Reminders and scheduled tasks run on this clock.`,
        doneText: tz ? `Set to ${tz}.${tz !== browserTz ? ` This device is on ${browserTz}.` : ""}` : undefined,
        // Only the untouched UTC default counts as not done; any other zone was chosen on purpose.
        done: Boolean(tz && (tz === browserTz || tz !== "UTC")),
        to: "/tasks",
        action: "Set timezone",
      },
      {
        id: "channel",
        title: "Link a messaging app",
        why: `Talk to ${name} from Telegram, WhatsApp, Slack, Discord and more, and get reminders there instead of only in this app.`,
        doneText: linked.length ? `Linked: ${[...new Set(linked.map((i) => i.label))].join(", ")}.` : undefined,
        done: linked.length > 0,
        to: "/settings/channels",
        action: "Set up a channel",
      },
      {
        id: "search",
        title: "Web search",
        why: `${name} can already search a few free sources. Two more levels search the whole web. Your AI model key doesn't cover web search.`,
        done: search != null && search.inUse !== "basic",
        optional: true,
        levels: searchLevels(search),
        to: "/settings/search",
        action: "Choose",
      },
      {
        id: "email",
        title: `Give ${name} an email address`,
        why: `Email ${name} and get replies in the same thread. Needs a domain on Cloudflare.`,
        doneText: channels?.email.assistantAddress ? `${channels.email.assistantAddress}.` : undefined,
        done: Boolean(channels?.email.assistantAddress),
        optional: true,
        to: "/settings/channels",
        action: "Set up email",
      },
      {
        id: "instructions",
        title: "Tell it about yourself",
        why: `Standing instructions ${name} follows everywhere: how you like answers, what you do, what to avoid.`,
        doneText: "Instructions written.",
        done: Boolean(memory?.instructions.content.trim()),
        optional: true,
        to: "/settings/memory",
        action: "Write instructions",
      },
    ];
    loading.value = false;
  }

  const required = computed(() => items.value.filter((i) => !i.optional));
  const progress = computed(() => ({ done: required.value.filter((i) => i.done).length, total: required.value.length }));
  const complete = computed(() => !loading.value && progress.value.done === progress.value.total);
  return { items, loading, progress, complete, load };
}
