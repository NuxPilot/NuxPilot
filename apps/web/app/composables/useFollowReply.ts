import { nextTick, onBeforeUnmount, type Ref, watch } from "vue";

/** This close to the end counts as being there. */
const NEAR_PX = 40;
/** The last text and the buttons under it are drawn just after a reply ends. */
const SETTLE_MS = 600;

/**
 * Keeps the end of a reply in view while it is written, until the owner scrolls up; scrolling back
 * to the end follows again. Only the owner's own input counts as scrolling up: the page also moves
 * up by itself, for example when the Thinking text folds away. (Nuxt UI's own auto-scroll can't
 * tell the two apart, and misses what is drawn after the reply ends.)
 */
export function useFollowReply(log: Ref<{ $el?: HTMLElement } | null>, busy: Ref<boolean>) {
  let following = true;
  let settling = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let detach = () => {};

  const scrollParent = (el: HTMLElement) => {
    let n = el.parentElement;
    while (n && !/auto|scroll/.test(getComputedStyle(n).overflowY)) n = n.parentElement;
    return n;
  };

  let toEnd = () => {};

  watch(
    log,
    (component) => {
      detach();
      const el = component?.$el;
      const box = el && scrollParent(el);
      if (!el || !box) return;
      const atEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight <= NEAR_PX;
      toEnd = () => {
        if (following && (busy.value || settling)) box.scrollTop = box.scrollHeight;
      };

      let touchY = 0;
      let dragging = false;
      let last = box.scrollTop;
      const up = () => {
        if (box.scrollHeight > box.clientHeight) following = false;
      };
      const on = new AbortController();
      const opts = { signal: on.signal, passive: true };
      box.addEventListener("wheel", (e) => e.deltaY < 0 && up(), opts);
      box.addEventListener("touchstart", (e) => (touchY = e.touches[0]?.clientY ?? 0), opts);
      box.addEventListener("touchmove", (e) => (e.touches[0]?.clientY ?? 0) > touchY + 5 && up(), opts);
      box.addEventListener("keydown", (e) => ["ArrowUp", "PageUp", "Home"].includes(e.key) && !(e.target as HTMLElement).closest("input, textarea") && up(), opts);
      // The scroll bar belongs to the box itself, not to anything in it.
      box.addEventListener("pointerdown", (e) => (dragging = e.target === box), opts);
      window.addEventListener("pointerup", () => (dragging = false), opts);
      box.addEventListener(
        "scroll",
        () => {
          if (dragging && box.scrollTop < last) up();
          else if (box.scrollTop > last && atEnd()) following = true;
          last = box.scrollTop;
        },
        opts,
      );
      const sizes = new ResizeObserver(() => toEnd());
      sizes.observe(el);
      sizes.observe(box);
      detach = () => {
        on.abort();
        sizes.disconnect();
      };
    },
    { flush: "post" },
  );

  watch(busy, (now) => {
    clearTimeout(timer);
    settling = !now;
    if (settling) timer = setTimeout(() => (settling = false), SETTLE_MS);
    void nextTick(() => toEnd());
  });

  onBeforeUnmount(() => {
    clearTimeout(timer);
    detach();
  });

  /** The owner sent something: show what comes, wherever they had scrolled to. */
  return { follow: () => (following = true) };
}
