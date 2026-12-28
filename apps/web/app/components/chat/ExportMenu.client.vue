<script setup lang="ts">
import type { ButtonProps, DropdownMenuItem } from "@nuxt/ui";
import type { ExportFormat, ExportKind } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

/**
 * Export a report, note or chat (PDF, Word, Markdown, HTML), or a project as a zip: download it,
 * open a printable page, or email it to yourself. Downloads go through fetch so a failure shows a
 * message instead of a page of JSON.
 */
const props = withDefaults(
  defineProps<{
    userId: string;
    kind: ExportKind;
    /** The file path, chat id or project id. */
    target: string;
    label?: string;
    button?: ButtonProps & Record<string, unknown>;
  }>(),
  { label: "Export", button: () => ({}) },
);
const hub = useHub(props.userId);
const dialogs = useDialogs();
const toast = useToast();
const busy = ref(false);

// Which "Send to me" destinations are set up. One question per page for every menu on it
// (Files can show dozens), asked again after a minute in case a channel was connected meanwhile.
type Destinations = { email: boolean; telegram: boolean };
const destinations = ref<Destinations>({ email: false, telegram: false });
onMounted(async () => {
  destinations.value = await cachedDestinations(props.userId, () => hub.exportDestinations()).catch(() => destinations.value);
});

const url = (format: ExportFormat | "zip", inline = false) =>
  `/agents/hub/${encodeURIComponent(props.userId)}/download?${new URLSearchParams({
    kind: props.kind,
    ref: props.target,
    ...(props.kind === "project" ? {} : { format }),
    ...(inline ? { inline: "1" } : {}),
  })}`;

const NAMES: Record<ExportFormat | "zip", string> = { pdf: "PDF", docx: "Word", md: "Markdown", html: "HTML", zip: "zip" };

async function download(format: ExportFormat | "zip") {
  busy.value = true;
  // PDFs come from a headless browser: a few seconds, longer if it has to start.
  const wait = format === "pdf" ? toast.add({ title: "Making the PDF…", icon: "i-lucide-loader-circle", duration: 0 }) : null;
  try {
    const res = await fetch(url(format));
    if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `Export failed (${res.status})`);
    const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1];
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name ? decodeURIComponent(name) : `export.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  } catch (e) {
    dialogs.fail(`Could not export as ${NAMES[format]}`, errorText(e));
  } finally {
    if (wait) toast.remove(wait.id);
    busy.value = false;
  }
}

async function send(format: ExportFormat | "zip", to: "email" | "telegram") {
  busy.value = true;
  const wait = format === "pdf" ? toast.add({ title: "Making the PDF…", icon: "i-lucide-loader-circle", duration: 0 }) : null;
  try {
    const r = await hub.sendExport(props.kind, props.target, format, to);
    dialogs.ok("Sent", `${r.fileName} is on its way to ${r.to}.`);
  } catch (e) {
    dialogs.fail(to === "email" ? "Could not email it" : "Could not send it to Telegram", errorText(e));
  } finally {
    if (wait) toast.remove(wait.id);
    busy.value = false;
  }
}

/** The "Send to me" group: only destinations that are set up; a hint when none is. */
const sendItems = computed<DropdownMenuItem[]>(() => {
  const d = destinations.value;
  const formats: [ExportFormat | "zip", string][] = props.kind === "project" ? [["zip", "zip"]] : [["pdf", "PDF"], ["docx", "Word"]];
  const items: DropdownMenuItem[] = [];
  if (d.email) for (const [f, n] of formats) items.push({ label: `Email ${n}`, icon: "i-lucide-mail", onSelect: () => send(f, "email") });
  if (d.telegram) for (const [f, n] of formats) items.push({ label: `Telegram ${n}`, icon: "i-lucide-send", onSelect: () => send(f, "telegram") });
  if (!items.length) items.push({ label: "Set up email or Telegram", icon: "i-lucide-settings", onSelect: () => navigateTo("/settings/channels") });
  return [{ type: "label", label: "Send to me" }, ...items];
});

const items = computed<DropdownMenuItem[][]>(() =>
  props.kind === "project"
    ? [
        [{ type: "label", label: "Whole project" }, { label: "Download zip", icon: "i-lucide-file-archive", onSelect: () => download("zip") }],
        sendItems.value,
      ]
    : [
        [
          { type: "label", label: "Download" },
          { label: "PDF", icon: "i-lucide-file-text", onSelect: () => download("pdf") },
          { label: "Word (.docx)", icon: "i-lucide-file-type", onSelect: () => download("docx") },
          { label: "Markdown", icon: "i-lucide-file-code", onSelect: () => download("md") },
          { label: "HTML", icon: "i-lucide-file-code-2", onSelect: () => download("html") },
        ],
        [{ label: "Open printable page", icon: "i-lucide-printer", onSelect: () => void window.open(url("html", true), "_blank", "noopener") }],
        sendItems.value,
      ],
);
</script>

<template>
  <UDropdownMenu :items="items" :content="{ align: 'end' }">
    <UButton icon="i-lucide-download" :label="label" color="neutral" variant="ghost" :loading="busy" v-bind="button" />
  </UDropdownMenu>
</template>
