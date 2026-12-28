<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";

defineProps<{ collapsed?: boolean }>();
const { me, refresh } = useMe();
const colorMode = useColorMode();
const appVersion = useRuntimeConfig().public.appVersion as string;

async function signOut() {
  await authClient.signOut();
  await refresh();
  await navigateTo("/login");
}

const items = computed<DropdownMenuItem[][]>(() => [
  [{ type: "label", label: me.value?.user?.name ?? "", description: me.value?.user?.email }],
  [
    {
      label: "Appearance",
      icon: "i-lucide-sun-moon",
      children: (["system", "light", "dark"] as const).map((mode) => ({
        label: mode[0]!.toUpperCase() + mode.slice(1),
        icon: { system: "i-lucide-monitor", light: "i-lucide-sun", dark: "i-lucide-moon" }[mode],
        type: "checkbox" as const,
        checked: colorMode.preference === mode,
        onSelect: (e: Event) => {
          e.preventDefault();
          colorMode.preference = mode;
        },
      })),
    },
    { label: "Settings", icon: "i-lucide-settings", to: "/settings" },
  ],
  [{ label: "Sign out", icon: "i-lucide-log-out", onSelect: signOut }],
  [{ type: "label", label: `${PRODUCT_NAME} v${appVersion}`, icon: "i-lucide-info" }],
]);
</script>

<template>
  <UDropdownMenu :items="items" :content="{ align: 'center', collisionPadding: 12 }" :ui="{ content: collapsed ? 'w-48' : 'w-(--reka-dropdown-menu-trigger-width)' }">
    <UButton
      :avatar="{ alt: me?.user?.name ?? 'You' }"
      :label="collapsed ? undefined : (me?.user?.name ?? 'You')"
      :trailing-icon="collapsed ? undefined : 'i-lucide-chevrons-up-down'"
      color="neutral"
      variant="ghost"
      block
      :square="collapsed"
      class="data-[state=open]:bg-elevated"
      :ui="{ trailingIcon: 'text-dimmed' }"
    />
  </UDropdownMenu>
</template>
