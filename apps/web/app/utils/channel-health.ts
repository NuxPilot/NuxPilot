import type { ChannelsOverview, DiscordStatus } from "@nuxpilot/engine/web-types";
import { ago } from "~/utils/dates";

export type Channel = ChannelsOverview["channels"][number];
/**
 * Plain-language status for a connected channel: did the platform reach us, was it refused, did
 * our last message fail. "Nothing received yet" is the usual sign of a webhook not set up.
 */
export function channelHealth(c: Channel): { tone: "good" | "bad" | "idle"; text: string }[] {
  const h = c.health;
  const out: { tone: "good" | "bad" | "idle"; text: string }[] = [];
  if (h.problem) out.push({ tone: "bad", text: h.problem });
  if (h.lastEventAt) out.push({ tone: "good", text: `Last message from ${c.label} arrived ${ago(h.lastEventAt)}.` });
  else if (h.verifiedAt) out.push({ tone: "good", text: `${c.label} verified the callback URL ${ago(h.verifiedAt)}. No messages yet: send one to test.` });
  else if (!h.problem) {
    out.push({
      tone: "idle",
      text: c.id === "telegram"
        ? "Nothing received yet. Send the bot a message to test."
        : c.id === "discord"
        ? "Nothing received from Discord yet. In a DM with the bot, type /ask hello to test."
        : c.id === "slack"
        ? "Nothing received from Slack yet. Check that Event Subscriptions says Verified, then message the app."
        : `Nothing received from ${c.label} yet. If you have sent a message, check the callback URL${c.verifyToken ? ", verify token" : ""} and subscriptions in ${c.label}'s settings.`,
    });
  }
  if (h.rejectedAt && (!h.lastEventAt || h.rejectedAt > h.lastEventAt)) {
    const why = h.rejectStatus === 401 || h.rejectStatus === 403
      ? `the signature didn't match. Check the ${c.id === "x" ? "API key secret" : c.id === "telegram" ? "bot (press Replace bot)" : c.id === "slack" ? "Signing secret (press Update)" : "App secret"}.`
      : `NuxPilot answered with error ${h.rejectStatus}.`;
    out.push({ tone: "bad", text: `A message from ${c.label} was refused ${ago(h.rejectedAt)}: ${why}` });
  }
  if (h.lastErrorAt && h.lastError) out.push({ tone: "bad", text: `Sending to ${c.label} failed ${ago(h.lastErrorAt)}: ${h.lastError}` });
  return out;
}

/** A plain-language line about how Discord DMs are arriving right now. */
export function discordLine(d: DiscordStatus): string {
  if (d.mode === "gateway") return d.connected ? "Connected to Discord: DMs arrive instantly." : "Connecting to Discord…";
  if (!d.channels) return "Link your Discord account first (type /ask hello in a DM with the bot), so NuxPilot knows which DM to check.";
  const last = d.lastCheckAt ? `last checked ${ago(d.lastCheckAt)}` : "not checked yet";
  const next = d.nextCheckAt ? `, next check in about ${Math.max(1, Math.round((d.nextCheckAt - Date.now()) / 1000))} s` : "";
  return `Checking your DM on a timer: ${last}${next}.`;
}
