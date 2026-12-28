<script setup lang="ts">
defineProps<{ title: string; description?: string; confirmLabel?: string; danger?: boolean }>();
const emit = defineEmits<{ close: [ok: boolean] }>();
</script>

<template>
  <UModal :title="title" :description="description" :close="false" @update:open="(o) => !o && emit('close', false)">
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" label="Cancel" @click="emit('close', false)" />
        <UButton :color="danger ? 'error' : 'primary'" :label="confirmLabel ?? 'Confirm'" autofocus @click="emit('close', true)" />
      </div>
    </template>
  </UModal>
</template>
