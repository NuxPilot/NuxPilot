import ConfirmDialog from "~/components/ui/ConfirmDialog.vue";
import PromptDialog from "~/components/ui/PromptDialog.vue";

/** Promise-based confirm and prompt dialogs, plus toasts for results. */
export function useDialogs() {
  const overlay = useOverlay();
  const toast = useToast();
  const confirmModal = overlay.create(ConfirmDialog);
  const promptModal = overlay.create(PromptDialog);

  return {
    confirm: async (opts: { title: string; description?: string; confirmLabel?: string; danger?: boolean }) =>
      Boolean(await confirmModal.open(opts).result),
    prompt: async (opts: { title: string; label?: string; value?: string; confirmLabel?: string }) =>
      ((await promptModal.open(opts).result) as string | null) ?? null,
    ok: (title: string, description?: string) => toast.add({ title, description, color: "success", icon: "i-lucide-circle-check" }),
    fail: (title: string, description?: string) => toast.add({ title, description, color: "error", icon: "i-lucide-circle-alert" }),
  };
}
