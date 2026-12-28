<script setup lang="ts">
import AppSearch from "~/components/shell/AppSearch.client.vue";
import ChatList from "~/components/chat/ChatList.client.vue";
import SetupNudge from "~/components/shell/SetupNudge.client.vue";
import UpdateNotice from "~/components/shell/UpdateNotice.client.vue";

const { me } = useMe();
const assistant = useAssistantName();
const nav = [
  { label: "Tasks", icon: "i-lucide-alarm-clock", to: "/tasks" },
  { label: "Skills", icon: "i-lucide-hammer", to: "/skills" },
  { label: "Learned", icon: "i-lucide-lightbulb", to: "/learned" },
  { label: "Files", icon: "i-lucide-folder", to: "/files" },
  { label: "Settings", icon: "i-lucide-settings", to: "/settings" },
];

/** Past the chat list, which can be long, to the page itself. */
function skipToPage() {
  const panel = document.querySelector<HTMLElement>("[id^='nuxpilot-panel-']");
  if (!panel) return;
  panel.tabIndex = -1;
  panel.focus();
}
</script>

<template>
  <UDashboardGroup unit="px" storage-key="nuxpilot">
    <UButton label="Skip to the page" class="fixed left-2 top-0 z-50 -translate-y-[200%] focus:translate-y-2" @click="skipToPage" />
    <UDashboardSidebar
      collapsible
      resizable
      :default-size="272"
      :min-size="220"
      :max-size="400"
      :collapsed-size="64"
      :ui="{ footer: 'border-t border-default' }"
    >
      <template #header="{ collapsed }">
        <UTooltip :text="`${assistant}'s main chat`" :disabled="!collapsed">
          <NuxtLink to="/chat/main" class="flex items-center gap-2 px-1 min-w-0" :class="collapsed && 'justify-center w-full'">
            <AppLogo :size="26" />
            <span v-if="!collapsed" class="flex flex-col leading-tight min-w-0">
              <span class="font-semibold truncate">{{ assistant }}</span>
              <span class="text-xs text-dimmed">{{ PRODUCT_NAME }}</span>
            </span>
          </NuxtLink>
        </UTooltip>
      </template>

      <template #default="{ collapsed }">
        <UDashboardSearchButton :collapsed="collapsed" class="bg-transparent ring-default" label="Search…" />
        <ClientOnly>
          <ChatList v-if="me?.user" :user-id="me.user.id" :collapsed="collapsed" />
        </ClientOnly>
      </template>

      <template #footer="{ collapsed }">
        <div class="flex flex-col gap-1 w-full">
          <ClientOnly><SetupNudge v-if="me?.user" :user-id="me.user.id" :collapsed="collapsed" /></ClientOnly>
          <ClientOnly><UpdateNotice v-if="me?.user" :collapsed="collapsed" /></ClientOnly>
          <UNavigationMenu :items="nav" orientation="vertical" :collapsed="collapsed" tooltip />
          <UserMenu :collapsed="collapsed" />
        </div>
      </template>
    </UDashboardSidebar>

    <ClientOnly>
      <AppSearch v-if="me?.user" :user-id="me.user.id" />
    </ClientOnly>

    <slot />
  </UDashboardGroup>
</template>
