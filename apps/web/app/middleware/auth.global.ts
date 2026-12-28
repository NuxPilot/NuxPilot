/** Route guard: no owner yet → /setup; signed out → /login; signed in → away from both. */
export default defineNuxtRouteMiddleware(async (to) => {
  // Share links are public: anyone with the link may read the copy.
  if (to.path.startsWith("/s/")) return;
  // Meta (and anyone messaging the assistant) must be able to read these.
  if (["/privacy", "/data-deletion"].includes(to.path.replace(/\/$/, ""))) return;
  const { me, refresh } = useMe();
  const state = me.value ?? (await refresh());
  if (!state.setupComplete) return to.path === "/setup" ? undefined : navigateTo("/setup");
  if (!state.user) {
    if (to.path === "/login") return;
    // Come back here after signing in (only pages that matter for that: a plain visit to / needs no note).
    return navigateTo(to.path === "/" ? "/login" : { path: "/login", query: { next: to.fullPath } });
  }
  if (to.path === "/login" || to.path === "/setup") return navigateTo("/");
});
