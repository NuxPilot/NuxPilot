<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { PushDevice } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

/**
 * Settings → App: install NuxPilot as an app, and push notifications on this device. Messages
 * the assistant starts (reminders, finished tasks and research) then also pop up as a
 * notification, even when NuxPilot isn't open.
 */
const props = defineProps<{ userId: string }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();
const assistant = useAssistantName();

const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const permission = ref<NotificationPermission | "unsupported">(supported ? Notification.permission : "unsupported");
const thisEndpoint = ref<string | null>(null);
const devices = ref<PushDevice[]>([]);
const busy = ref("");

const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
/** iPhone and iPad only allow notifications for apps added to the Home Screen. */
const needsHomeScreen = isIos && !standalone;

// Chrome, Edge and Android offer an install prompt; we show our own button for it.
type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
const installPrompt = ref<InstallPrompt | null>(null);
const installed = ref(standalone);
const onPrompt = (e: Event) => {
  e.preventDefault();
  installPrompt.value = e as InstallPrompt;
};
const onInstalled = () => {
  installed.value = true;
  installPrompt.value = null;
};

onMounted(async () => {
  window.addEventListener("beforeinstallprompt", onPrompt);
  window.addEventListener("appinstalled", onInstalled);
  await load();
});
onBeforeUnmount(() => {
  window.removeEventListener("beforeinstallprompt", onPrompt);
  window.removeEventListener("appinstalled", onInstalled);
});

async function load() {
  try {
    devices.value = await hub.listPushDevices();
    if (supported) {
      const reg = await navigator.serviceWorker.getRegistration();
      thisEndpoint.value = (await reg?.pushManager.getSubscription())?.endpoint ?? null;
    }
  } catch (e) {
    dialogs.fail("Could not load notification settings", errorText(e));
  }
}

const onHere = computed(() => Boolean(thisEndpoint.value && permission.value === "granted"));

async function install() {
  const p = installPrompt.value;
  if (!p) return;
  await p.prompt();
  const { outcome } = await p.userChoice;
  installPrompt.value = null;
  if (outcome === "accepted") dialogs.ok("NuxPilot is installed", "Open it from your apps or home screen.");
}

/** A name for this device in the list, e.g. "Windows · Chrome". No personal details. */
function deviceLabel(): string {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? "Android" : isIos ? (/iPad/.test(ua) ? "iPad" : "iPhone") : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${os} · ${browser}${standalone ? " (app)" : ""}`;
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function turnOn() {
  busy.value = "on";
  try {
    permission.value = await Notification.requestPermission();
    if (permission.value !== "granted") {
      dialogs.fail("Notifications are blocked", "Your browser said no. Allow notifications for this site in the browser's site settings, then try again.");
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const key = await hub.pushPublicKey();
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    devices.value = await hub.savePushSubscription(sub.toJSON(), deviceLabel());
    thisEndpoint.value = sub.endpoint;
    dialogs.ok("Notifications are on for this device", "Press Send a test to check.");
  } catch (e) {
    dialogs.fail("Could not turn on notifications", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function turnOff() {
  busy.value = "off";
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      devices.value = await hub.removePushSubscription(sub.endpoint);
      await sub.unsubscribe();
    }
    thisEndpoint.value = null;
    dialogs.ok("Notifications are off for this device");
  } catch (e) {
    dialogs.fail("Could not turn off notifications", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function test() {
  busy.value = "test";
  try {
    const r = await hub.sendTestPush();
    devices.value = r.devices;
    if (r.sent) dialogs.ok(`Sent to ${r.sent} device${r.sent === 1 ? "" : "s"}`, "It should pop up in a few seconds.");
    else dialogs.fail("Nothing was sent", "No device could take it. Turn notifications on here first, or check the problems shown below.");
  } catch (e) {
    dialogs.fail("Could not send", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function remove(d: PushDevice) {
  devices.value = await hub.removePushSubscription(d.id);
  if (d.id && !devices.value.some((x) => x.id === d.id) && thisEndpoint.value) await load();
}
</script>

<template>
  <UPageCard title="Install NuxPilot" variant="subtle">
    <template #description>
      Use NuxPilot like an app: its own window and an icon on your home screen or dock. It's the same app as this page, nothing to download.
    </template>
    <p v-if="installed" class="text-sm text-muted flex items-center gap-1.5"><UIcon name="i-lucide-circle-check" class="size-4 text-success" /> You're using the installed app.</p>
    <div v-else-if="installPrompt"><UButton label="Install NuxPilot" icon="i-lucide-download" @click="install" /></div>
    <ul v-else class="text-sm text-muted list-disc ps-5 flex flex-col gap-1">
      <li v-if="isIos">On iPhone or iPad: open this page in Safari, tap Share, then <strong>Add to Home Screen</strong>.</li>
      <template v-else>
        <li>Chrome or Edge on a computer: the install icon at the right of the address bar, or the menu → <strong>Install NuxPilot</strong>.</li>
        <li>Android: the browser menu → <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
        <li>Safari on a Mac: File → <strong>Add to Dock</strong>.</li>
      </template>
    </ul>
  </UPageCard>

  <UPageCard title="Notifications on this device" variant="subtle">
    <template #description>
      When a reminder, a scheduled task or a research job of yours is done, {{ assistant }} can pop up a notification here, even when NuxPilot is closed.
      Tapping it opens the main chat. You can turn it on for each phone and computer you use.
    </template>
    <UAlert v-if="!supported && !needsHomeScreen" color="neutral" variant="subtle" icon="i-lucide-info" description="This browser can't show notifications from websites. Try Chrome, Edge, Firefox or Safari." />
    <UAlert
      v-else-if="needsHomeScreen"
      color="warning"
      variant="subtle"
      icon="i-lucide-smartphone"
      title="First, add NuxPilot to your Home Screen"
      description="iPhone and iPad only allow notifications for apps on the Home Screen. In Safari tap Share, then Add to Home Screen. Open NuxPilot from the new icon and come back to this page."
    />
    <template v-else>
      <UAlert
        v-if="permission === 'denied'"
        color="warning"
        variant="subtle"
        icon="i-lucide-bell-off"
        description="Notifications are blocked for this site. Allow them in your browser's site settings (the icon left of the address), then reload this page."
      />
      <div class="flex flex-wrap items-center gap-2">
        <UBadge :label="onHere ? 'On for this device' : 'Off for this device'" :color="onHere ? 'success' : 'neutral'" variant="subtle" />
        <UButton v-if="!onHere" label="Turn on" icon="i-lucide-bell" :loading="busy === 'on'" :disabled="permission === 'denied'" @click="turnOn" />
        <UButton v-else label="Turn off" icon="i-lucide-bell-off" color="neutral" variant="outline" :loading="busy === 'off'" @click="turnOff" />
        <UButton label="Send a test" icon="i-lucide-send" color="neutral" variant="outline" :loading="busy === 'test'" :disabled="!devices.length" @click="test" />
      </div>
    </template>

    <div v-if="devices.length" class="text-sm">
      <p class="font-medium mb-1">Devices with notifications on</p>
      <ul class="divide-y divide-default">
        <li v-for="d in devices" :key="d.id" class="flex items-center gap-3 py-2" data-push-device>
          <UIcon name="i-lucide-monitor-smartphone" class="size-4 text-muted" />
          <div class="flex-1 min-w-0">
            <p class="truncate">{{ d.label }}</p>
            <p class="text-xs" :class="d.lastError ? 'text-warning' : 'text-muted'">
              {{ d.lastError ? `Last try failed: ${d.lastError}` : `Last notification ${ago(d.lastOkAt)}` }}
            </p>
          </div>
          <UButton label="Remove" size="sm" color="neutral" variant="ghost" @click="remove(d)" />
        </li>
      </ul>
    </div>
  </UPageCard>
</template>
