<script setup lang="ts">
import { renderMarkdown } from "~/utils/markdown";

/** Markdown text of a reply. A component of its own, so it is rendered again only when its text changes. */
const props = defineProps<{ text: string }>();
const html = computed(() => renderMarkdown(props.text));
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- markdown-it with raw HTML off -->
  <div class="md" v-html="html" />
</template>
