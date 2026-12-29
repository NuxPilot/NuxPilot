/** The Settings pages, for the Settings menu and for Search. `about` is what else people call them. */
export const SETTINGS_SECTIONS: { label: string; icon: string; to: string; about: string }[] = [
  { label: "Getting started", icon: "i-lucide-list-checks", to: "/settings/start", about: "setup steps" },
  { label: "Model", icon: "i-lucide-cpu", to: "/settings", about: "AI models and keys" },
  { label: "Usage", icon: "i-lucide-chart-column", to: "/settings/usage", about: "costs and spending cap" },
  { label: "Personalise", icon: "i-lucide-brain", to: "/settings/memory", about: "name, memory and instructions" },
  { label: "Appearance", icon: "i-lucide-sun-moon", to: "/settings/appearance", about: "light or dark" },
  { label: "Tools", icon: "i-lucide-sliders-horizontal", to: "/settings/tools", about: "what needs approval" },
  { label: "Web search", icon: "i-lucide-search", to: "/settings/search", about: "three levels, free and paid" },
  { label: "Connectors", icon: "i-lucide-plug", to: "/settings/connectors", about: "other services" },
  { label: "Channels", icon: "i-lucide-messages-square", to: "/settings/channels", about: "messaging apps and email" },
  { label: "App", icon: "i-lucide-smartphone", to: "/settings/app", about: "install and notifications" },
  { label: "API & MCP", icon: "i-lucide-key-round", to: "/settings/api", about: "keys for other apps" },
  { label: "Shared links", icon: "i-lucide-share-2", to: "/settings/shares", about: "chats anyone can read" },
  { label: "Browser", icon: "i-lucide-globe", to: "/settings/browser", about: "sites and sign-ins" },
  { label: "Security", icon: "i-lucide-shield", to: "/settings/security", about: "password, passkeys, signed-in devices" },
  { label: "Backup", icon: "i-lucide-archive", to: "/settings/backup", about: "export, import and moving" },
];
