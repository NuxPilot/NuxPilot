<script setup lang="ts">
/** Pages anyone can read without signing in (see middleware/auth.global.ts). */
</script>

<template>
  <div class="min-h-dvh bg-(--ui-bg)">
    <header class="border-b border-(--ui-border) bg-(--ui-bg-muted)">
      <div class="max-w-3xl mx-auto px-4 py-3 flex items-center gap-2">
        <AppLogo :size="22" />
        <span class="font-semibold">{{ PRODUCT_NAME }}</span>
      </div>
    </header>
    <main class="max-w-3xl mx-auto px-4 py-8 md">
      <slot />
    </main>
  </div>
</template>
