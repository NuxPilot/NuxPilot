<script setup lang="ts">
import type { NuxtError } from "#app";

// Shown for unknown addresses and for errors that stop a page. app.vue isn't rendered then, so
// this sets its own title and wraps itself in UApp.
const props = defineProps<{ error: NuxtError }>();
const missing = computed(() => props.error.status === 404);
const title = computed(() => (missing.value ? "Page not found" : "Something went wrong"));
useHead({ title: () => `${title.value} · ${PRODUCT_NAME}`, link: [{ rel: "icon", type: "image/svg+xml", href: "/favicon.svg" }] });

const reload = () => window.location.reload();
</script>

<template>
  <UApp>
    <main class="min-h-dvh flex flex-col items-center justify-center gap-4 px-4 text-center">
      <AppWordmark :height="36" class="mb-2" />
      <h1 class="text-xl font-semibold">{{ title }}</h1>
      <p class="text-muted max-w-md">
        {{ missing ? "There's nothing at this address. The link may be old, or mistyped." : "The page couldn't be shown. Try again; if it keeps happening, check that both Workers are deployed." }}
      </p>
      <div class="flex gap-2">
        <UButton label="Back to chat" @click="clearError({ redirect: '/' })" />
        <UButton v-if="!missing" label="Try again" color="neutral" variant="outline" @click="reload" />
      </div>
    </main>
  </UApp>
</template>
