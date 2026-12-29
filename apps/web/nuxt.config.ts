import { readFileSync } from "node:fs";

/** The app's version comes from the root package.json, so there is one place to bump it. */
const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };

// Nuxt 4.7 with Nuxt 5 behaviour turned on, running on Nitro v3 (the `nitro` package is installed
// instead of `nitropack`). When Nuxt 5 is stable: bump `nuxt`, drop `future.compatibilityVersion`.

/**
 * What the app's pages may load: only its own things. If the assistant were tricked into writing
 * something that calls out, the browser refuses it. Nuxt's own start-up script is inline, and so are
 * the component library's styles. blob: is for pictures, sound and files the page itself made.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

export default defineNuxtConfig({
  compatibilityDate: "2026-12-01",
  future: { compatibilityVersion: 5 },
  devtools: { enabled: false },
  ssr: true,
  modules: ["@nuxt/ui"],
  // Components sit in one folder per area; their names stay as they are (no folder prefix).
  components: [{ path: "~/components", pathPrefix: false }],
  css: ["~/assets/css/main.css"],
  // No third-party requests from the app: fonts come from npm (@fontsource, see main.css)
  // instead of Google Fonts, and icons from the local Lucide set instead of the Iconify API. Our
  // own Worker serves both.
  ui: { fonts: false },
  icon: {
    provider: "server",
    serverBundle: { collections: ["lucide"] },
    clientBundle: { scan: true },
    fallbackToApi: false,
  },
  colorMode: { preference: "system", fallback: "light" },
  runtimeConfig: { public: { appVersion: version } },
  // No other site may show NuxPilot in a frame (clickjacking), above all the "Allow" page apps
  // send the owner to. NuxPilot's own frames (file previews) still work.
  routeRules: {
    "/**": { headers: { "x-frame-options": "SAMEORIGIN", "content-security-policy": CSP } },
    // Files, pictures and printable pages from the engine, never the app's own pages: no scripts and
    // nothing from outside. Set here because these rules replace the ones a response came with.
    "/agents/**": { headers: { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" } },
    // Public share links: not indexed, not cached (revoking works at once), no referrer to linked sites.
    "/s/**": { headers: { "x-robots-tag": "noindex, nofollow", "cache-control": "no-store", "referrer-policy": "no-referrer" } },
  },
  nitro: {
    preset: "cloudflare_module",
  },
  typescript: { strict: true },
});
