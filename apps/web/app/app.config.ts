export default defineAppConfig({
  ui: {
    // The brand scales, defined in assets/css/main.css.
    colors: { primary: "sky-brand", neutral: "ink" },
    // Cards shrink to the screen: wide content wraps or scrolls in its own box, not the whole page.
    pageCard: { slots: { container: "min-w-0", wrapper: "min-w-0", body: "max-w-full" } },
    // Errors can hold long addresses.
    alert: { slots: { description: "wrap-anywhere" } },
    // Menus close at once, without fading out: the page takes no clicks until the fade has ended,
    // and browsers can stretch that to seconds.
    select: { slots: { content: "data-[state=closed]:animate-none!" } },
    selectMenu: { slots: { content: "data-[state=closed]:animate-none!" } },
    dropdownMenu: { slots: { content: "data-[state=closed]:animate-none!" } },
    toast: { slots: { description: "wrap-anywhere" } },
  },
});
