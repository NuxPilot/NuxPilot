<script setup lang="ts">
const props = defineProps<{ title: string; label?: string; value?: string; confirmLabel?: string }>();
const emit = defineEmits<{ close: [value: string | null] }>();
const text = ref(props.value ?? "");
const submit = () => text.value.trim() && emit("close", text.value.trim());
</script>

<template>
  <UModal :title="title" :close="false" @update:open="(o) => !o && emit('close', null)">
    <template #body>
      <form @submit.prevent="submit">
        <UFormField :label="label">
          <UInput v-model="text" autofocus class="w-full" />
        </UFormField>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" label="Cancel" @click="emit('close', null)" />
        <UButton :label="confirmLabel ?? 'Save'" :disabled="!text.trim()" @click="submit" />
      </div>
    </template>
  </UModal>
</template>
