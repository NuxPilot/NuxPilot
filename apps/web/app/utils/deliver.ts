import { CHANNEL_IDS, CHANNEL_LABELS } from "@nuxpilot/shared";
import { HIDDEN_CHANNELS } from "./channel-setup";

/** Where a task result or research summary goes besides the web app (NOTICE_PREFERENCES). */
export const DELIVER_OPTIONS: { label: string; value: string }[] = [
  { label: "Automatically", value: "auto" },
  { label: "Web app only", value: "web" },
  ...CHANNEL_IDS.filter((id) => !HIDDEN_CHANNELS.has(id)).map((id) => ({ label: CHANNEL_LABELS[id], value: id })),
];
