<script setup lang="ts">
import { attachedNote, baseName, CHANNEL_LABELS, readApproval, splitAttached } from "@nuxpilot/shared";
import type { FileUIPart, UIMessage } from "ai";
import { chatFileSrc, isChatImage, uploadChatImage, usePilotChat } from "~/composables/usePilotChat";
import { useChatMenu, wasDeletedHere } from "~/composables/useChatMenu";
import { useFollowReply } from "~/composables/useFollowReply";
import { useHub } from "~/composables/useHub";
import { keepQueue, type QueuedMessage, takeQueue, useUnsentCheck } from "~/composables/useUnsent";

const assistant = useAssistantName();

const props = defineProps<{ userId: string; chatId: string }>();
const { messages, status, error, connected, loaded, recovering, resumed, hasUnsent, preparing, send, stop, regenerate, clear, respondToApproval, replyVersions, useReplyVersion, modelChoice, setModelChoice, editAndResend } =
  usePilotChat({ userId: props.userId, chatId: props.chatId });
const hub = useHub(props.userId);
const { chats, projects, ready, archiveChat, listSkills } = hub;
const { chatMenu } = useChatMenu(hub);
const toast = useToast();
const dialogs = useDialogs();

const chat = computed(() => chats.value.find((c) => c.id === props.chatId));
const project = computed(() => (chat.value?.projectId ? projects.value.find((p) => p.id === chat.value!.projectId) : undefined));
useHead({ title: () => chat.value?.title || "Chat" });
let goneTold = false;
// A chat deleted in another tab (or a stale URL): fall back to the main chat.
watch([ready, chat], () => {
  if (!ready.value || chat.value) return;
  if (!goneTold && props.chatId !== "main" && !wasDeletedHere(props.chatId)) {
    goneTold = true;
    toast.add({
      title: "That chat isn't here any more",
      description: "It was deleted, or its address is wrong. This is Main, your main chat.",
      icon: "i-lucide-message-square-off",
      color: "neutral",
    });
  }
  void navigateTo("/chat/main", { replace: true });
});

// ---- Composer -------------------------------------------------------------------------------

const input = ref("");
const files = ref<File[]>([]);
const uploading = ref(false);
const MAX_FILES = 5;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ACCEPT = "image/*,application/pdf,text/*,.md,.csv,.json,.docx,.xlsx";

// Paste, drop and the attach button all land here: keep within the limits.
watch(files, (list) => {
  const tooBig = list.filter((f) => f.size > MAX_FILE_BYTES);
  if (tooBig.length) dialogs.fail(`${tooBig[0]!.name} is over 10 MB`, "Upload large files under Files instead.");
  const kept = list.filter((f) => f.size <= MAX_FILE_BYTES).slice(0, MAX_FILES);
  if (list.length - tooBig.length > MAX_FILES) dialogs.fail(`Up to ${MAX_FILES} files per message`);
  if (kept.length !== list.length) files.value = kept;
});

/** User messages that came in from a messenger carry its context in their metadata. */
function viaChannel(m: { role: string; metadata?: unknown }): string | null {
  if (m.role !== "user") return null;
  const id = (m.metadata as { messenger?: { messengerId?: string } } | undefined)?.messenger?.messengerId;
  return id ? ((CHANNEL_LABELS as Record<string, string>)[id] ?? id) : null;
}

/** The spending cap stopped the reply (BudgetExceededError in the engine): link to where it is raised. */
const overBudget = computed(() => error.value?.message.includes("Settings → Usage"));

const busy = computed(() => status.value === "streaming" || status.value === "submitted");

const log = ref<{ $el?: HTMLElement } | null>(null);
const { follow } = useFollowReply(log, busy);

/**
 * Images go to the model inline (vision). Other files are saved to the shared workspace and the
 * message names their paths: not every model accepts PDF or text file parts, but every chat can
 * open workspace files with its `read` tool.
 */
async function submit() {
  const text = input.value.trim();
  if ((!text && !files.value.length) || busy.value || uploading.value) return;
  const attached = files.value;
  input.value = "";
  files.value = [];
  if (!(await preparing(deliver(text, attached)))) {
    // Upload failed: give the message back so nothing is lost.
    input.value = text;
    files.value = attached;
  }
}

async function deliver(text: string, attached: File[]): Promise<boolean> {
  const imageFiles = attached.filter(isChatImage);
  const others = attached.filter((f) => !isChatImage(f));
  let message = text;
  const images: FileUIPart[] = [];
  if (attached.length) {
    uploading.value = true;
    try {
      for (const f of imageFiles) images.push(await uploadChatImage(props.userId, props.chatId, f));
      const day = new Date().toISOString().slice(0, 10);
      const paths: string[] = [];
      for (const f of others) {
        const path = `/workspace/uploads/${day}/${f.name.replace(/[\\/]/g, "_")}`;
        await $fetch(`/agents/hub/${encodeURIComponent(props.userId)}/files?path=${encodeURIComponent(path)}`, {
          method: "PUT",
          body: f,
          headers: { "content-type": "application/octet-stream" },
        });
        paths.push(path);
      }
      if (paths.length) message = `${text}\n\n${attachedNote(paths)}`.trim();
    } catch (e) {
      dialogs.fail("Upload failed", errorText(e));
      return false;
    } finally {
      uploading.value = false;
    }
  }
  follow();
  void send(message, images);
  return true;
}

// ---- Typing while a reply runs: queue, or steer --------------------------------------------------

/** Messages typed while a reply runs (UChatPrompt adds them). Each is sent when the reply ends. */
const queue = ref<QueuedMessage[]>(takeQueue(props.chatId));

watch([status, uploading, connected, resumed, () => queue.value.length], async () => {
  if (busy.value || uploading.value || !queue.value.length || !connected.value || !resumed.value) return;
  const [next, ...rest] = queue.value;
  queue.value = rest;
  if (!(await preparing(deliver(next!.text.trim(), next!.files ?? [])))) queue.value = [next!, ...queue.value];
});

// Leaving the chat with messages still queued: they wait here, and the owner is told so.
useUnsentCheck(() => queue.value.length > 0 || hasUnsent());
onBeforeUnmount(() => {
  if (!queue.value.length) return;
  keepQueue(props.chatId, [...queue.value]);
  dialogs.ok(
    queue.value.length === 1 ? "1 message not sent yet" : `${queue.value.length} messages not sent yet`,
    `Waiting in "${chat.value?.title ?? "Chat"}". Open that chat to send ${queue.value.length === 1 ? "it" : "them"}.`,
  );
});

/** "Send now" on a queued message (UChatPrompt has moved it first): stop the reply, so it goes next. */
function steer() {
  if (busy.value) void stop();
}

// ---- Edit and resend -----------------------------------------------------------------------------

const editingId = ref("");
const editText = ref("");
const textOf = (m: UIMessage) => m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n");

function startEdit(m: UIMessage) {
  editingId.value = m.id;
  editText.value = splitAttached(textOf(m)).text;
}

async function saveEdit(m: UIMessage) {
  const text = editText.value.trim();
  if (!text) return;
  const before = splitAttached(textOf(m));
  if (text === before.text.trim()) {
    editingId.value = "";
    return;
  }
  const ok = await editAndResend(m.id, before.files.length ? `${text}\n\n${attachedNote(before.files)}` : text).catch(() => false);
  if (ok) editingId.value = "";
  else dialogs.fail("Couldn't edit that message", "Wait for the reply to finish, then try again.");
}

const { skills, slashIndex, slashQuery, slashMatches, pickSkill, onComposerKeydown } = useSkillMenu(input, listSkills);

function addSpoken(text: string) {
  input.value = input.value.trim() ? `${input.value.trim()} ${text}` : text;
}

async function confirmClear() {
  const ok = await dialogs.confirm({
    title: "Clear this chat?",
    description: "Its messages are deleted. Memory, files and the chat itself are kept.",
    confirmLabel: "Clear",
    danger: true,
  });
  if (!ok) return;
  try {
    await clear();
  } catch (e) {
    dialogs.fail("Could not clear the chat", errorText(e));
  }
}

const { lastAssistantId, versions, viewing, browsingOld, partsOf, keepVersion } = useReplyVersions({ messages, status, connected, replyVersions, useReplyVersion });

// ---- Message actions ------------------------------------------------------------------------

const rated = ref<Record<string, number | undefined>>({});
const copied = ref("");

async function rate(id: string, rating: 1 | -1) {
  const before = rated.value[id];
  rated.value = { ...rated.value, [id]: rating };
  try {
    await $fetch("/api/feedback", { method: "POST", body: { chatId: props.chatId, messageId: id, rating } });
  } catch (e) {
    rated.value = { ...rated.value, [id]: before };
    dialogs.fail("Could not save your rating", errorText(e));
  }
}

// Ratings from earlier visits. One pressed while these load is newer, so it wins.
onMounted(async () => {
  const saved = await $fetch<{ ratings: Record<string, number> }>("/api/feedback", { query: { chatId: props.chatId } }).catch(() => null);
  if (saved) rated.value = { ...saved.ratings, ...rated.value };
});

function copy(m: UIMessage) {
  const text = partsOf(m).filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n");
  void navigator.clipboard.writeText(text);
  copied.value = m.id;
  setTimeout(() => (copied.value = ""), 1500);
}

const statusBadge = computed(() => {
  if (!connected.value) return { label: "Connecting", color: "neutral" as const };
  if (recovering.value) return { label: "Recovering a reply", color: "warning" as const };
  return null;
});

const suggestions = [
  { icon: "i-lucide-newspaper", text: "What's in the news today?" },
  { icon: "i-lucide-file-search", text: "Search my files for invoices" },
  { icon: "i-lucide-list-checks", text: "Help me plan my week" },
  { icon: "i-lucide-brain", text: "What do you remember about me?" },
];
</script>

<template>
  <UDashboardPanel id="chat" :ui="{ body: 'p-0 sm:p-0' }">
    <template #header>
      <UDashboardNavbar :title="chat?.title ?? 'Chat'" :ui="{ title: 'truncate' }">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <UButton
            v-if="project"
            :to="`/projects/${project.id}`"
            :label="project.name"
            icon="i-lucide-folder"
            color="neutral"
            variant="ghost"
            size="sm"
            class="max-w-48"
            :ui="{ label: 'truncate' }"
          />
          <template v-if="chat?.archivedAt">
            <UBadge label="Archived" icon="i-lucide-archive" color="neutral" variant="subtle" />
            <UButton label="Unarchive" icon="i-lucide-archive-restore" color="neutral" variant="ghost" size="sm" @click="archiveChat(chatId, false)" />
          </template>
          <UBadge v-if="statusBadge" :label="statusBadge.label" :color="statusBadge.color" variant="subtle" />
          <ChatModelMenu :get="modelChoice" :set="setModelChoice" />
          <ShareChat v-if="messages.length" :user-id="userId" :chat-id="chatId" />
          <UTooltip v-if="messages.length" text="Export chat">
            <ExportMenu :user-id="userId" kind="chat" :target="chatId" label="" :button="{ 'aria-label': 'Export chat' }" />
          </UTooltip>
          <UTooltip text="Clear chat">
            <IconButton v-if="messages.length" icon="i-lucide-eraser" color="neutral" variant="ghost" tip="Clear chat" @click="confirmClear" />
          </UTooltip>
          <UDropdownMenu v-if="chat && !chat.main" :items="chatMenu(chat)" :content="{ align: 'end' }">
            <IconButton icon="i-lucide-ellipsis" color="neutral" variant="ghost" tip="Chat menu" />
          </UDropdownMenu>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <UContainer class="flex-1 flex flex-col gap-4 sm:gap-6 max-w-3xl py-6">
        <!-- Shown after a moment, so a chat that opens quickly doesn't flicker. -->
        <div
          v-if="!messages.length && !loaded"
          role="status"
          class="flex-1 flex items-center justify-center gap-2 text-sm text-muted animate-[fade-in_200ms_400ms_both]"
        >
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" /> Loading the conversation…
        </div>
        <div v-else-if="!messages.length" class="flex-1 flex flex-col items-center justify-center gap-6 text-center py-12">
          <div class="flex flex-col items-center gap-2">
            <UIcon name="i-lucide-sparkles" class="size-10 text-primary" />
            <h1 class="text-2xl font-semibold text-highlighted">How can I help?</h1>
            <p class="text-muted text-sm max-w-md">{{ assistant }} searches the web, reads your files, uses a browser and remembers what matters.</p>
          </div>
          <div class="grid sm:grid-cols-2 gap-2 w-full max-w-lg">
            <UButton
              v-for="s in suggestions"
              :key="s.text"
              :icon="s.icon"
              :label="s.text"
              color="neutral"
              variant="outline"
              class="justify-start"
              @click="input = s.text"
            />
          </div>
        </div>

        <UChatMessages
          v-else
          ref="log"
          :messages="messages"
          :status="status"
          :user="{ side: 'right', variant: 'soft' }"
          :assistant="{ side: 'left', variant: 'naked' }"
        >
          <template #content="message">
            <p v-if="viaChannel(message)" class="flex items-center gap-1 text-[11px] text-muted mb-0.5">
              <UIcon name="i-lucide-smartphone" class="size-3" /> via {{ viaChannel(message) }}
            </p>
            <div v-if="editingId === message.id" class="flex flex-col gap-2 min-w-64 sm:min-w-96">
              <UTextarea
                v-model="editText"
                autoresize
                :maxrows="12"
                autofocus
                aria-label="Edit your message"
                @keydown.enter.exact.prevent="saveEdit(message)"
                @keydown.esc.prevent="editingId = ''"
              />
              <div class="flex items-center justify-end gap-2">
                <span class="text-xs text-muted me-auto">This replaces your message and everything after it.</span>
                <UButton label="Cancel" color="neutral" variant="ghost" size="sm" @click="editingId = ''" />
                <UButton label="Send" icon="i-lucide-send" size="sm" :disabled="!editText.trim()" @click="saveEdit(message)" />
              </div>
            </div>
            <template v-for="(part, i) in editingId === message.id ? [] : partsOf(message)" :key="`${message.id}-${i}`">
              <ChatMarkdown v-if="part.type === 'text' && message.role === 'assistant'" :text="part.text" />
              <ApprovalNote v-else-if="part.type === 'text' && readApproval(part.text)" :approval="readApproval(part.text)!" />
              <template v-else-if="part.type === 'text'">
                <p v-if="splitAttached(part.text).text" class="whitespace-pre-wrap">{{ splitAttached(part.text).text }}</p>
                <div v-if="splitAttached(part.text).files.length" class="flex flex-wrap gap-1 my-1">
                  <UBadge v-for="path in splitAttached(part.text).files" :key="path" icon="i-lucide-paperclip" :label="baseName(path)" :title="path" color="neutral" variant="subtle" />
                </div>
              </template>
              <img
                v-else-if="part.type === 'file' && part.mediaType.startsWith('image/')"
                :src="chatFileSrc(userId, part.url)"
                :alt="part.filename || 'image'"
                class="max-w-64 max-h-52 rounded-lg my-1"
              />
              <UBadge v-else-if="part.type === 'file'" icon="i-lucide-paperclip" :label="part.filename || part.mediaType" color="neutral" variant="subtle" class="my-1" />
              <UChatReasoning
                v-else-if="part.type === 'reasoning' && part.text"
                :text="part.text"
                :streaming="busy && message.id === lastAssistantId && part.state !== 'done'"
                unmount-on-hide
                class="my-1"
              />
              <ChatToolCall v-else-if="isTool(part)" :user-id="userId" :part="part" @respond="(ok) => respondToApproval(part, ok)" />
            </template>
          </template>

          <template #actions="message">
            <div v-if="message.role === 'user' && !busy && editingId !== message.id && textOf(message) && !readApproval(textOf(message))" class="flex items-center gap-0.5">
              <UTooltip text="Edit and resend">
                <IconButton icon="i-lucide-pencil" size="sm" color="neutral" variant="ghost" tip="Edit and resend" @click="startEdit(message)" />
              </UTooltip>
            </div>
            <div v-if="message.role === 'assistant' && !(busy && message.id === lastAssistantId)" class="flex items-center gap-0.5">
              <UTooltip :text="copied === message.id ? 'Copied' : 'Copy'">
                <IconButton :icon="copied === message.id ? 'i-lucide-check' : 'i-lucide-copy'" size="sm" color="neutral" variant="ghost" tip="Copy" @click="copy(message)" />
              </UTooltip>
              <UTooltip v-if="message.id === lastAssistantId" text="Retry">
                <IconButton icon="i-lucide-rotate-ccw" size="sm" color="neutral" variant="ghost" tip="Retry" @click="regenerate(message.id)" />
              </UTooltip>
              <template v-if="message.id === lastAssistantId && versions.length > 1">
                <IconButton icon="i-lucide-chevron-left" size="sm" color="neutral" variant="ghost" tip="Previous reply" :disabled="viewing <= 0" @click="viewing--" />
                <span class="text-xs text-muted tabular-nums">{{ viewing + 1 }} / {{ versions.length }}</span>
                <IconButton icon="i-lucide-chevron-right" size="sm" color="neutral" variant="ghost" tip="Next reply" :disabled="viewing >= versions.length - 1" @click="viewing++" />
                <UButton v-if="browsingOld" label="Use this reply" size="sm" variant="soft" @click="keepVersion" />
              </template>
              <UTooltip text="Good answer">
                <IconButton icon="i-lucide-thumbs-up" size="sm" :color="rated[message.id] === 1 ? 'primary' : 'neutral'" variant="ghost" tip="Good answer" :aria-pressed="rated[message.id] === 1" @click="rate(message.id, 1)" />
              </UTooltip>
              <UTooltip text="Bad answer">
                <IconButton icon="i-lucide-thumbs-down" size="sm" :color="rated[message.id] === -1 ? 'primary' : 'neutral'" variant="ghost" tip="Bad answer" :aria-pressed="rated[message.id] === -1" @click="rate(message.id, -1)" />
              </UTooltip>
            </div>
          </template>

          <!-- Empty on purpose: with a footer, the scroll-to-bottom button sits above the message box, not behind it. -->
          <template #footer />
        </UChatMessages>

      </UContainer>
    </template>

    <template #footer>
      <UContainer id="chat-composer" class="max-w-3xl pb-4 sm:pb-6 relative" @keydown.capture="onComposerKeydown">
        <div
          v-if="slashQuery !== null"
          class="absolute bottom-full inset-x-4 sm:inset-x-6 mb-1 z-10 rounded-lg border border-default bg-default shadow-lg overflow-hidden"
          data-slash-menu
        >
          <p class="px-3 py-1.5 text-xs text-muted border-b border-default">Skills · ↑↓ to choose · Enter to pick · Esc to close</p>
          <ul v-if="slashMatches.length" role="listbox" aria-label="Skills" class="max-h-64 overflow-auto py-1">
            <li
              v-for="(s, i) in slashMatches"
              :key="s.name"
              role="option"
              :aria-selected="i === slashIndex"
              class="px-3 py-1.5 cursor-pointer flex flex-col"
              :class="i === slashIndex ? 'bg-elevated' : ''"
              @mousedown.prevent="pickSkill(s.name)"
              @mouseenter="slashIndex = i"
            >
              <span class="text-sm font-medium text-highlighted">/{{ s.name }}</span>
              <span class="text-xs text-muted line-clamp-1">{{ s.description }}</span>
            </li>
          </ul>
          <p v-else-if="skills === null || skills.length" class="px-3 py-2 text-sm text-muted">{{ skills === null ? "Couldn't load skills." : "No skill matches that." }}</p>
          <p v-else class="px-3 py-2 text-sm text-muted">
            No skills yet. {{ assistant }} proposes them as it learns; see <ULink to="/skills" class="text-primary">Skills</ULink>.
          </p>
        </div>
        <!-- By the box, not after the messages: there it can be below the part of the chat in view. -->
        <UAlert
          v-if="error"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          class="mb-2"
          :description="error.message"
          :actions="overBudget ? [{ label: 'Usage settings', to: '/settings/usage', color: 'error', variant: 'outline' }] : undefined"
        />
        <UChatPrompt
          v-model="input"
          v-model:files="files"
          v-model:queue="queue"
          :status="busy ? status : undefined"
          :accept="ACCEPT"
          multiple
          :maxrows="8"
          :loading="uploading"
          :placeholder="`Message ${assistant}…`"
          variant="subtle"
          @submit="submit"
          @send="steer"
        >
          <template #footer="{ open }">
            <div class="flex items-center gap-1">
              <UTooltip text="Attach files (images go to the model; others are saved to your files)">
                <IconButton icon="i-lucide-paperclip" color="neutral" variant="ghost" tip="Attach files" @click="open" />
              </UTooltip>
              <MicButton :user-id="userId" :disabled="uploading" @text="addSpoken" />
              <span class="text-xs text-dimmed hidden sm:inline">{{
                busy ? "Enter queues your message · Send now stops the reply" : "Enter to send · Shift+Enter for a new line · / for skills"
              }}</span>
            </div>
            <UChatPromptSubmit :status="uploading ? 'submitted' : status" :disabled="!busy && !input.trim() && !files.length" @stop="stop" @reload="regenerate()" />
          </template>
        </UChatPrompt>
      </UContainer>
    </template>
  </UDashboardPanel>
</template>
