# Troubleshooting

## Chat

| Problem | What to do |
|---|---|
| Replies say the model failed, or "invalid x-api-key" | **Settings → Model → Test current**. Check the key, your credit with the provider, and the model id. Add a **Chat backup** so a failure doesn't stop you. |
| ChatGPT sign-in: "You can't continue with this workspace and plan" | OpenAI only allows this with ChatGPT Plus or Pro. Use a paid account, or an API key. |
| "The ChatGPT connection has ended" | Open **Settings → Model**, choose **OpenAI → My ChatGPT plan** and connect it again. |
| "Your ChatGPT plan's usage limit is reached" | Wait for your allowance to renew, or raise the limit you set for NuxPilot at chatgpt.com/settings/usage. A **Chat backup** answers in the meantime. |
| "The backup model took over recently" on the Model page | Your main model failed and the backup answered. Check the main model's key, credit or limits. |
| Pilot refuses to reply and mentions a cap | You've reached a spending cap. Raise or remove it in **Settings → Usage → Budget**. |
| A step shows **blocked for safety** | Pilot read outside content in that reply. Confirm in your next message ("yes, save it"). See [Tools and safety](11-tools-and-safety.md). |
| Pilot stops partway through a long job | It reached the limit of 20 steps for one reply. Say "carry on", or ask for [research](07-tasks-and-research.md#deep-research). |
| "That chat isn't here any more" | The chat was deleted, or its address is wrong. NuxPilot opens Main instead. |
| Pilot says it can't use a tool | Check **Settings → Tools**. "Ask me first" tools are off in messaging apps and tasks. |
| Pilot says it can't find something, or that it used basic search | Basic search only covers a few free sources. Connect a free Firecrawl account or add Cloudflare credits in **Settings → Web search**. See [Web search](21-web-search.md). |
| Pilot says a web search level has stopped working | The next level has taken over, so nothing is broken. **Settings → Web search** shows why, and what to do. |
| Pilot didn't see my photo | Your chat model may not handle pictures. Set an **Images** model in Settings → Model. |
| The page looks signed out after a refresh | Sign in again. If it keeps happening, check that you open NuxPilot at the address `pnpm nuxpilot setup` gave you. |

## Channels

Look at the **health lines** under the channel on **Settings → Channels** first.

| Problem | What to do |
|---|---|
| "Nothing received yet" after you messaged the bot | The platform isn't sending to NuxPilot. For WhatsApp and Messenger, check the Callback URL, Verify token and the **messages** subscription in the platform's settings (see [Channels](06-channels.md)). For Slack, check that Event Subscriptions says **Verified**. |
| "A message was refused … the signature didn't match" | The secret is wrong. Press **Update** and re-enter the App secret (Meta) or Signing secret (Slack), or **Replace bot** for Telegram. |
| "Sending … failed" | Read the reason shown. Often an expired token (WhatsApp temporary tokens last a day: use a System User token), or the 24-hour window. |
| The bot only ever replies with a code | Your account isn't linked. Type the code under **Link your account**. |
| Discord DMs are slow | By default DMs are checked every few seconds while chatting and about every 45 seconds when quiet. Use `/ask` for an instant answer, or turn on **Instant DMs**. |
| `/stop` or `/help` does nothing in Slack | Type a space before the slash. Without it, Slack takes it for one of its own commands. |
| No reply in a group chat | Pilot only answers direct messages. |
| Reminders don't arrive on WhatsApp or Messenger | Outside their 24-hour window Pilot can't start a conversation there. Message Pilot there first, or choose another app under **Messages Pilot starts**. |
| Email to Pilot bounces | Send from your account's address, or add the address under **Email → Add an address**. Mail that fails SPF, DKIM or DMARC is refused. |
| Pilot can't start emails to me | In the Cloudflare dashboard, open **Compute → Email Service → Email Sending** and onboard your domain, then press **Send a test** under **Messages Pilot starts**. |

## Other

| Problem | What to do |
|---|---|
| A connector shows **failed** | Read the reason shown. "Nothing answered as a connector at this address" usually means the URL is wrong. "This service needs a sign-in or a key" means it has to be added again with a key (see [Connectors](12-connectors.md#fixing-and-removing)). Otherwise press **Reconnect**, or **Authorize** if it needs a sign-in. |
| A file isn't found by search | Check the Files page for **failed** files, and press **Reindex now**. Scanned PDFs with no text can't be searched. |
| A task didn't run | Check **Your timezone** on the Tasks page, that the task isn't paused, and its last result. Make sure no spending cap was reached. |
| Notifications don't arrive | Check **Settings → App**: notifications on for this device, permission allowed in the browser. On iPhone, NuxPilot must be on the Home Screen. |
| The Skills page won't let me approve | One or more tests failed. Ask Pilot to fix it, or add a missing secret and press **Run tests again**. |

## Still stuck?

- Export a backup before you try anything drastic.
- If you run NuxPilot yourself, the Cloudflare dashboard's **Workers & Pages → nuxpilot-engine → Logs** shows what happened, and **Agents** shows each turn if agent tracing is on.
