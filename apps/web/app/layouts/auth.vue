<template>
  <div class="min-h-dvh grid place-items-center bg-(--ui-bg-muted) px-4 py-10">
    <div class="w-full max-w-sm">
      <div class="flex justify-center mb-6">
        <AppWordmark :height="36" />
      </div>
      <slot />
    </div>
  </div>
</template>
