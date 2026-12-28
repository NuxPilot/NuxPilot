<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { ChatSummary } from "@nuxpilot/engine/web-types";

const props = defineProps<{ chat: ChatSummary; active: boolean; collapsed?: boolean; menu: DropdownMenuItem[][] }>();

const when = (t: number) => {
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString() ? timeOnly(d) : dayMonth(d);
};

const icon = computed(() => (props.chat.main ? "i-lucide-star" : props.chat.archivedAt ? "i-lucide-archive" : "i-lucide-message-square"));
const iconTip = computed(() => (props.chat.main ? "Main chat: messaging apps and reminders land here" : props.chat.archivedAt ? "Archived" : "Chat"));
const hasMenu = computed(() => props.menu.flat().length > 0);
</script>

<template>
  <!-- Right-click opens the same menu as the ⋯ button. -->
  <UContextMenu :items="menu" :disabled="!hasMenu">
    <div
      class="group relative flex items-center rounded-md hover:bg-elevated/70"
      :class="active && 'bg-elevated'"
      :data-chat-id="chat.id"
    >
      <UTooltip :text="chat.title" :disabled="!collapsed" :content="{ side: 'right' }">
        <NuxtLink :to="`/chat/${chat.id}`" class="flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-sm">
          <IconTip v-if="!collapsed" :name="icon" :tip="iconTip" class="size-4 shrink-0 text-dimmed" />
          <UIcon v-else :name="icon" class="size-4 shrink-0 text-dimmed" />
          <template v-if="!collapsed">
            <span class="flex-1 min-w-0">
              <span class="block truncate" :class="active ? 'font-medium text-highlighted' : 'text-default'">{{ chat.title }}</span>
              <span v-if="chat.preview" class="block truncate text-xs text-muted">{{ chat.preview }}</span>
            </span>
            <!-- The ⋯ button takes this spot when it shows (hover, open chat, touch screens). -->
            <span
              class="text-[11px] text-dimmed shrink-0 group-hover:invisible group-has-[[data-state=open]]:invisible"
              :class="hasMenu && (active ? 'invisible' : '[@media(hover:none)]:invisible')"
            >{{ when(chat.updatedAt) }}</span>
          </template>
        </NuxtLink>
      </UTooltip>
      <UDropdownMenu v-if="!collapsed && hasMenu" :items="menu" :content="{ align: 'end' }">
        <IconButton
          icon="i-lucide-ellipsis"
          size="xs"
          color="neutral"
          variant="ghost"
          tip="Chat actions"
          class="absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
          :class="active && 'opacity-100'"
        />
      </UDropdownMenu>
    </div>
  </UContextMenu>
</template>
