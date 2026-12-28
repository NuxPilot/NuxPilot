/**
 * For forms on pages that arrive as finished HTML: people can type before the scripts have loaded.
 * Takes over what they typed so far (each key of `state` is an input's name), where Vue would
 * empty the fields. Returns whether the page is ready; until then the form can't be sent, because
 * the browser would send it itself and reload the page.
 */
export function useEarlyForm<K extends string>(state: Record<K, string>) {
  if (import.meta.client && useNuxtApp().isHydrating) {
    for (const key of Object.keys(state) as K[]) {
      const typed = document.querySelector<HTMLInputElement>(`form input[name="${key}"]`)?.value;
      if (typed) state[key] = typed;
    }
  }
  const ready = ref(false);
  onMounted(() => (ready.value = true));
  return ready;
}
