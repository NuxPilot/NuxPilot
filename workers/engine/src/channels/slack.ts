/**
 * Slack: the official Chat SDK adapter does the work (Events API webhooks, signature checks,
 * Markdown to mrkdwn). This module checks a bot token and writes the app manifest the owner
 * pastes into "Create an app → From a manifest", so setting Slack up is mostly copy and paste.
 */

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Who the bot is, from its token. */
export async function checkSlack(botToken: string, fetcher: Fetcher = (u, i) => fetch(u, i)): Promise<{ botUserId: string; account: string }> {
  if (!botToken.startsWith("xoxb-")) throw new Error("That isn't a bot token. In your Slack app, open OAuth & Permissions and copy the Bot User OAuth Token (it starts with xoxb-).");
  const res = await fetcher("https://slack.com/api/auth.test", { method: "POST", headers: { authorization: `Bearer ${botToken}` } });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; user?: string; user_id?: string; team?: string };
  if (!data.ok || !data.user_id) {
    throw new Error(data.error === "invalid_auth" || data.error === "not_authed" ? "Slack refused that token. Install the app to your workspace again and copy the new token." : `Slack said: ${data.error ?? res.status}`);
  }
  return { botUserId: data.user_id, account: `@${data.user ?? "bot"} in ${data.team ?? "Slack"}` };
}

/** The Slack app manifest: a DM-first bot that hears DMs and @mentions at the given URL. */
export function slackManifest(requestUrl: string, name: string): Record<string, unknown> {
  const clean = name.replace(/[^\p{L}\p{N} .'-]/gu, "").slice(0, 35) || "Pilot";
  return {
    display_information: { name: clean, description: "Your personal assistant, from NuxPilot." },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: clean, always_online: true },
    },
    oauth_config: {
      scopes: { bot: ["chat:write", "im:history", "im:read", "im:write", "app_mentions:read", "users:read", "files:read", "reactions:write"] },
    },
    settings: {
      event_subscriptions: { request_url: requestUrl, bot_events: ["message.im", "app_mention"] },
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  };
}
