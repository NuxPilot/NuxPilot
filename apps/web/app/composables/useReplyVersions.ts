import type { UIMessage } from "ai";
import { computed, type Ref, ref, shallowRef, watch } from "vue";

/** Reply versions: Retry keeps earlier replies, which can be paged through and brought back. */
export function useReplyVersions(chat: {
  messages: Readonly<Ref<UIMessage[]>>;
  status: Readonly<Ref<string>>;
  connected: Readonly<Ref<boolean>>;
  replyVersions: () => Promise<{ activeId: string; versions: UIMessage[] } | null>;
  useReplyVersion: (version: UIMessage) => Promise<boolean>;
}) {
  const { messages, status, connected, replyVersions } = chat;
  const lastAssistantId = computed(() => [...messages.value].reverse().find((m) => m.role === "assistant")?.id);
  const versions = shallowRef<UIMessage[]>([]);
  const viewing = ref(-1);
  const activeIndex = ref(-1);

  async function loadVersions() {
    try {
      const r = await replyVersions();
      versions.value = r?.versions ?? [];
      activeIndex.value = r ? r.versions.findIndex((v) => v.id === r.activeId) : -1;
      viewing.value = activeIndex.value;
    } catch {
      versions.value = [];
    }
  }

  watch([status, connected, () => messages.value.length], () => {
    if (connected.value && status.value === "ready") void loadVersions();
  }, { immediate: true });

  function partsOf(m: UIMessage) {
    if (m.id === lastAssistantId.value && viewing.value >= 0 && viewing.value !== activeIndex.value) {
      return versions.value[viewing.value]?.parts ?? m.parts;
    }
    return m.parts;
  }

  const browsingOld = computed(() => viewing.value >= 0 && viewing.value !== activeIndex.value);

  async function keepVersion() {
    const v = versions.value[viewing.value];
    if (v && (await chat.useReplyVersion(v))) await loadVersions();
  }

  return { lastAssistantId, versions, viewing, browsingOld, partsOf, keepVersion };
}
