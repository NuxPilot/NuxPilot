import { CHAT_IMAGE_TYPES, MAX_CHAT_IMAGE_BYTES } from "@nuxpilot/shared";
import { useChat } from "@ai-sdk/vue";
import type { FileUIPart, UIMessage } from "ai";
import { AgentClient } from "agents/client";
import { WebSocketChatTransport } from "agents/chat/transport";
import { onBeforeUnmount, shallowRef } from "vue";

type Part = UIMessage["parts"][number];

/**
 * Vue port of Think's `useAgentChat`, built on the framework-neutral pieces the Agents SDK ships:
 * `AgentClient` (the socket), `WebSocketChatTransport` (an AI SDK ChatTransport) and `useChat`.
 *
 * Covered: transcript on connect and from other tabs/channels, streaming, stop, resume of a
 * stream still running after a reload, regenerate, server-side message updates, clear,
 * tool-approval responses, edit and resend, and the recovery flag. Not yet: client-side tools.
 * (Messages sent while a reply runs are queued in the page; see PilotChat.)
 *
 * Connects to one chat facet: /agents/hub/<userId>/sub/chat/<chatId>. Client-only.
 */
export function usePilotChat(options: { userId: string; chatId: string }) {
  const path = `agents/hub/${encodeURIComponent(options.userId)}/sub/chat/${encodeURIComponent(options.chatId)}`;
  const client = new AgentClient({
    agent: "Hub",
    basePath: path,
    host: window.location.host,
    protocol: window.location.protocol === "https:" ? "wss" : "ws",
  });

  const transport = new WebSocketChatTransport<UIMessage>({ agent: client });
  // Fragments arrive many times a second, and each update redraws the chat: group them.
  const chat = useChat<UIMessage>({ id: `chat:${options.chatId}`, transport, throttle: 100 });
  const connected = shallowRef(false);
  const recovering = shallowRef(false);
  // True once the first transcript arrives: until then an empty list doesn't mean an empty chat.
  const loaded = shallowRef(false);
  /** This connection has had its transcript. */
  let synced = false;
  /** The server has said whether a reply is running here, and that reply (if any) has ended. */
  const resumed = shallowRef(false);
  /** A message was sent while offline: the socket holds it and sends it on connecting. */
  let unsent = false;
  /** Messages being prepared (files uploading), and whether the owner has left the chat. */
  let preparing = 0;
  let left = false;
  /** After leaving, the socket stays until everything has gone out. */
  const closeWhenSent = () => {
    if (left && !unsent && !preparing) client.close();
  };
  const idle = () => chat.status.value === "ready" || chat.status.value === "error";

  /** Asking the server whether a reply is running here; ends when that reply does, or when there is none. */
  let resuming: Promise<void> = Promise.resolve();
  /**
   * A message goes out while that question is still open: take "none" for the answer first. Its
   * real answer would mark the chat idle in the middle of the new request, and the (still empty)
   * transcript would then replace the message just sent.
   */
  const endResumeCheck = async () => {
    if (!transport.isAwaitingResume()) return;
    transport.handleStreamResumeNone();
    await resuming;
  };

  /** Show the stored transcript. While a reply streams, only the first one, put in front of that reply. */
  const showStored = (stored: UIMessage[]) => {
    if (idle()) chat.messages.value = stored;
    else if (!synced) {
      const here = new Map(chat.messages.value.map((m) => [m.id, m]));
      const ids = new Set(stored.map((m) => m.id));
      chat.messages.value = [...stored.map((m) => here.get(m.id) ?? m), ...chat.messages.value.filter((m) => !ids.has(m.id))];
    }
    synced = true;
    loaded.value = true;
  };

  /** The server sends no transcript on connect while a reply is running, so ask for it. */
  const fetchStored = async () => {
    try {
      const stored = await $fetch<UIMessage[]>(`/${path}/get-messages`);
      if (!synced && Array.isArray(stored)) showStored(stored);
    } catch (err) {
      console.warn("[chat] could not load the history", err);
      if (!left) setTimeout(() => connected.value && !synced && void fetchStored(), 3000);
    }
  };

  const onMessage = (event: MessageEvent) => {
    if (typeof event.data !== "string") return;
    let data: { type?: string; messages?: UIMessage[]; message?: UIMessage; recovering?: boolean };
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    switch (data.type) {
      // Authoritative transcript: on connect, and after turns from other tabs or channels.
      case "cf_agent_chat_messages":
        if (Array.isArray(data.messages)) showStored(data.messages);
        break;
      // Answers to resumeStream(). Left unhandled, it waits 5 s, then resets the chat's status and
      // clears its error, even when the owner has sent a message since.
      case "cf_agent_stream_resuming":
        transport.handleStreamResuming(data as never);
        if (!synced) void fetchStored();
        break;
      case "cf_agent_stream_resume_none":
        transport.handleStreamResumeNone(data as never);
        break;
      case "cf_agent_stream_pending":
        transport.handleStreamPending(data as never);
        break;
      case "cf_agent_message_updated": {
        const updated = data.message;
        if (!updated) break;
        const list = chat.messages.value;
        let idx = list.findIndex((m) => m.id === updated.id);
        if (idx < 0) {
          const ids = new Set(updated.parts.map(toolCallId).filter(Boolean));
          idx = list.findIndex((m) => m.parts.some((p) => ids.has(toolCallId(p))));
        }
        if (idx >= 0) chat.messages.value = list.map((m, i) => (i === idx ? updated : m));
        break;
      }
      case "cf_agent_chat_clear":
        chat.messages.value = [];
        break;
      case "cf_agent_chat_recovering":
        recovering.value = Boolean(data.recovering);
        break;
    }
  };

  client.addEventListener("open", () => {
    connected.value = true;
    // The socket has just sent what it held. Give it a moment to leave before closing.
    unsent = false;
    if (left) return void setTimeout(closeWhenSent, 1000);
    // The transcript normally follows at once. A busy server may not send it, so ask.
    setTimeout(() => connected.value && !synced && void fetchStored(), 1500);
    // Re-attach to a turn that was still streaming when the page reloaded.
    if (idle()) {
      resuming = chat
        .resumeStream()
        .catch(() => {})
        .finally(() => (resumed.value = true));
    } else resumed.value = true;
  });
  client.addEventListener("close", () => {
    connected.value = false;
    synced = false;
  });
  client.addEventListener("message", onMessage);

  onBeforeUnmount(() => {
    client.removeEventListener("message", onMessage);
    left = true;
    closeWhenSent();
  });

  return {
    messages: chat.messages,
    status: chat.status,
    error: chat.error,
    connected,
    loaded,
    recovering,
    resumed,
    /** True while a message exists only in this page. */
    hasUnsent: () => unsent || preparing > 0,
    /** Keeps the chat connected while `work` prepares and sends a message, even if the owner leaves. */
    preparing: async <T>(work: Promise<T>): Promise<T> => {
      preparing++;
      try {
        return await work;
      } finally {
        preparing--;
        setTimeout(closeWhenSent, 1000);
      }
    },
    /** Images go as already-uploaded `r2:` links (see uploadChatImage), never inline. */
    send: async (text: string, files?: FileUIPart[]) => {
      if (!connected.value) unsent = true;
      await endResumeCheck();
      return chat.sendMessage(files?.length ? { text, files } : { text });
    },
    /** Ends the reply on the server too. Leaving the page doesn't: the reply then finishes by itself. */
    stop: () => {
      transport.cancelActiveServerTurn();
      return chat.stop();
    },
    regenerate: async (messageId?: string) => {
      await endResumeCheck();
      return chat.regenerate(messageId ? { messageId } : undefined);
    },
    clear: async () => {
      await (client.call("clearChat", []) as unknown as Promise<void>);
      chat.messages.value = [];
    },
    /**
     * Edit and resend: the server stores the edited question beside the original (a new branch),
     * then this tab asks for a reply to it, streamed like any other. False when it can't be edited.
     */
    editAndResend: async (messageId: string, text: string) => {
      const edited = (await (client.call("editMessage", [messageId, text]) as unknown as Promise<UIMessage | null>)) ?? null;
      if (!edited) return false;
      const list = chat.messages.value;
      const i = list.findIndex((m) => m.id === messageId);
      chat.messages.value = [...list.slice(0, Math.max(i, 0)), edited];
      void chat.regenerate({ messageId: edited.id });
      return true;
    },
    /** The model this chat runs on; `choice` is "" when it follows Settings. */
    modelChoice: () => client.call("modelChoice", []) as unknown as Promise<{ choice: string; model: string }>,
    /** "" = Settings' chat model, "background", or "wa:<Workers AI model id>". */
    setModelChoice: (choice: string) => client.call("setModelChoice", [choice]) as unknown as Promise<{ choice: string; model: string }>,
    /** Every reply to the last question (Retry keeps the old ones), and which one is shown. */
    replyVersions: () =>
      client.call("replyVersions", []) as unknown as Promise<{ activeId: string; versions: UIMessage[] } | null>,
    /** Bring an older reply back as the shown one. */
    useReplyVersion: async (version: UIMessage) => {
      const ok = (await (client.call("useReplyVersion", [version.id]) as unknown as Promise<boolean>)) === true;
      // The server appends a copy; show it now rather than wait for the transcript broadcast.
      if (ok) chat.messages.value = [...chat.messages.value.slice(0, -1), { ...version }];
      return ok;
    },
    respondToApproval: (part: { toolCallId: string; approval?: { id?: string } }, approved: boolean) => {
      client.send(
        JSON.stringify({
          type: "cf_agent_tool_approval",
          toolCallId: part.toolCallId,
          approved,
          ...(part.approval?.id ? { approvalId: part.approval.id } : {}),
          autoContinue: true,
        }),
      );
    },
  };
}

function toolCallId(p: Part): string | undefined {
  return "toolCallId" in p ? (p.toolCallId as string) : undefined;
}

/** An image the model reads in chats; other files go to the workspace instead. */
export const isChatImage = (f: File) => CHAT_IMAGE_TYPES.includes(f.type) && f.size <= MAX_CHAT_IMAGE_BYTES;

/** Store an image for a chat (R2, on the owner's hub). The message then names it as `r2:c/...`. */
export async function uploadChatImage(userId: string, chatId: string, file: File): Promise<FileUIPart> {
  const r = await $fetch<{ url: string; mediaType: string }>(
    `/agents/hub/${encodeURIComponent(userId)}/blob?chat=${encodeURIComponent(chatId)}`,
    { method: "PUT", body: file, headers: { "content-type": file.type } },
  );
  return { type: "file", mediaType: r.mediaType, filename: file.name, url: r.url };
}

/** Turn a recording from the mic into text (Whisper on the owner's hub). */
export async function transcribe(userId: string, audio: Blob): Promise<string> {
  const r = await $fetch<{ text: string }>(`/agents/hub/${encodeURIComponent(userId)}/transcribe`, {
    method: "POST",
    body: audio,
    headers: { "content-type": audio.type || "audio/webm" },
  });
  return r.text;
}

/** Where the browser loads a message's file part from: `r2:` links go through the owner's hub. */
export function chatFileSrc(userId: string, url: string): string {
  return url.startsWith("r2:") ? `/agents/hub/${encodeURIComponent(userId)}/blob?key=${encodeURIComponent(url.slice(3))}` : url;
}
