<template>
  <div class="min-h-dvh grid place-items-center bg-(--ui-bg-muted) px-4 py-10">
    <div class="w-full max-w-sm">
      <div class="flex items-center justify-center gap-2 mb-6">
        <AppLogo :size="28" />
        <span class="text-lg font-semibold">{{ PRODUCT_NAME }}</span>
      </div>
      <slot />
    </div>
  </div>
</template>
