<script setup lang="ts">
// Every tab reads "<page> · NuxPilot". Pages name themselves with definePageMeta({ title });
// chats and projects set their own title (useHead in the component) once it is known.
const route = useRoute();
useHead({
  titleTemplate: (title) => (title ? `${title} · ${PRODUCT_NAME}` : PRODUCT_NAME),
  title: () => (route.meta.title as string | undefined) ?? "",
  link: [
    { rel: "icon", href: "/favicon.ico", sizes: "32x32" },
    { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
    // Installable app (PWA): manifest, home-screen icon on iPhone and iPad.
    { rel: "manifest", href: "/manifest.webmanifest" },
    { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
  ],
  meta: [
    { name: "theme-color", content: "#0b66c3" },
    { name: "apple-mobile-web-app-capable", content: "yes" },
    { name: "apple-mobile-web-app-title", content: PRODUCT_NAME },
  ],
});

// The service worker makes the app installable and shows push notifications (public/sw.js).
onMounted(() => {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch((err) => console.warn("[pwa] service worker", err));
});
</script>

<template>
  <UApp :toaster="{ position: 'bottom-right' }">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
