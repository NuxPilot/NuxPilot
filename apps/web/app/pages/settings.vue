<script setup lang="ts">
import type { NavigationMenuItem } from "@nuxt/ui";

const links: NavigationMenuItem[] = SETTINGS_SECTIONS.map(({ label, icon, to }) => ({ label, icon, to, exact: to === "/settings" }));

/** Narrow screens: the same sections in a drop-down, as a row of 14 tabs doesn't fit. */
const route = useRoute();
const sections = links.map((l) => ({ label: l.label!, icon: l.icon, value: l.to as string }));
const current = computed(() => sections.find((s) => s.value === route.path.replace(/\/$/, "")));

// The sections share one scrolling box, so a new one would open where the last was left.
const box = useTemplateRef<HTMLElement>("box");
watch(() => route.path, () => {
  if (!route.hash) box.value?.closest("[data-slot=body]")?.scrollTo(0, 0);
});
</script>

<template>
  <UDashboardPanel id="settings" :ui="{ body: 'lg:py-10' }">
    <template #header>
      <UDashboardNavbar title="Settings">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
      <UDashboardToolbar class="xl:hidden">
        <USelect
          :model-value="current?.value"
          :items="sections"
          value-key="value"
          :icon="current?.icon"
          placeholder="Choose a section"
          aria-label="Settings section"
          class="w-full sm:w-72"
          :ui="{ content: 'max-h-(--reka-select-content-available-height)' }"
          @update:model-value="(to: unknown) => navigateTo(String(to))"
        />
      </UDashboardToolbar>
    </template>
    <template #body>
      <div ref="box" class="flex gap-8 w-full">
        <UNavigationMenu
          :items="links"
          orientation="vertical"
          aria-label="Settings sections"
          class="hidden xl:block w-44 shrink-0 sticky top-0 self-start"
        />
        <div class="flex flex-col gap-6 sm:gap-8 w-full min-w-0 lg:max-w-2xl xl:max-w-5xl max-xl:mx-auto">
          <NuxtPage />
        </div>
      </div>
    </template>
  </UDashboardPanel>
</template>
