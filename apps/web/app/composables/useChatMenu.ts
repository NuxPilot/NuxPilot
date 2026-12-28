import type { DropdownMenuItem } from "@nuxt/ui";
import type { ChatSummary } from "@nuxpilot/engine/web-types";
import type { useHub } from "./useHub";

/** Chats the owner deleted in this tab, who needs no telling that they are gone. */
const deletedHere = new Set<string>();
export const wasDeletedHere = (chatId: string) => deletedHere.has(chatId);

/** A chat's menu (rename, move, archive, delete), for its row in the list and for the open chat. */
export function useChatMenu(hub: ReturnType<typeof useHub>, onMoved?: (projectId: string) => void) {
  const { projects, renameChat, deleteChat, archiveChat, moveChat, createProject } = hub;
  const route = useRoute();
  const toast = useToast();
  const dialogs = useDialogs();

  async function rename(c: ChatSummary) {
    const title = await dialogs.prompt({ title: "Rename chat", label: "Name", value: c.title });
    if (title) await renameChat(c.id, title);
  }

  async function move(c: ChatSummary, projectId: string | null) {
    try {
      await moveChat(c.id, projectId);
      if (projectId) onMoved?.(projectId);
    } catch (e) {
      dialogs.fail("Could not move the chat", errorText(e));
    }
  }

  async function setArchived(c: ChatSummary, value: boolean) {
    try {
      await archiveChat(c.id, value);
    } catch (e) {
      dialogs.fail(value ? "Could not archive the chat" : "Could not unarchive the chat", errorText(e));
      return;
    }
    if (!value) return;
    toast.add({
      title: `Archived “${c.title}”`,
      description: "Find it under Archived at the bottom of the list. A new message brings it back.",
      icon: "i-lucide-archive",
      actions: [{ label: "Undo", color: "neutral", variant: "outline", onClick: () => void archiveChat(c.id, false) }],
    });
  }

  async function remove(c: ChatSummary) {
    const ok = await dialogs.confirm({
      title: `Delete “${c.title}”?`,
      description: "The chat and its history are deleted for good. Memory and files are kept. To hide it instead, archive it.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    deletedHere.add(c.id);
    try {
      await deleteChat(c.id);
    } catch (e) {
      deletedHere.delete(c.id);
      dialogs.fail("Could not delete the chat", errorText(e));
      return;
    }
    if (route.path === `/chat/${c.id}`) await navigateTo("/chat/main");
  }

  // The main chat is where channels post: it cannot be moved, archived or deleted, so it has no menu.
  function chatMenu(c: ChatSummary): DropdownMenuItem[][] {
    if (c.main) return [];
    const targets: DropdownMenuItem[] = [
      ...projects.value.map((p) => ({
        label: p.name,
        icon: p.id === c.projectId ? "i-lucide-check" : "i-lucide-folder",
        disabled: p.id === c.projectId,
        onSelect: () => move(c, p.id),
      })),
      ...(c.projectId ? [{ type: "separator" as const }, { label: "No project", icon: "i-lucide-folder-minus", onSelect: () => move(c, null) }] : []),
      { type: "separator" as const },
      { label: "New project…", icon: "i-lucide-folder-plus", onSelect: () => newProjectFor(c) },
    ];
    return [
      [
        { label: "Rename", icon: "i-lucide-pencil", onSelect: () => rename(c) },
        { label: "Move to project", icon: "i-lucide-folder-input", children: [targets] },
        c.archivedAt
          ? { label: "Unarchive", icon: "i-lucide-archive-restore", onSelect: () => setArchived(c, false) }
          : { label: "Archive", icon: "i-lucide-archive", onSelect: () => setArchived(c, true) },
      ],
      [{ label: "Delete", icon: "i-lucide-trash-2", color: "error", onSelect: () => remove(c) }],
    ];
  }

  async function newProjectFor(c: ChatSummary) {
    const name = await dialogs.prompt({ title: "New project", label: "Name", confirmLabel: "Create and move" });
    if (!name) return;
    try {
      const p = await createProject({ name });
      await move(c, p.id);
    } catch (e) {
      dialogs.fail("Could not create the project", errorText(e));
    }
  }

  return { chatMenu };
}
