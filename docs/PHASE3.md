# Phase 3: Channels

Goal (from [PLAN.md](PLAN.md) §5.3 and §7): the same assistant reachable from Telegram, email, WhatsApp, Messenger and X as well as the web app, and strangers can't reach it.

Order: identity and pairing first, then Telegram, email, WhatsApp, Messenger, X, then proactive delivery.

## How a message gets in

1. The platform calls `https://<web>/messengers/<platform>/webhook`. The web Worker forwards the raw request to the engine, which hands it to the owner's `Hub`. The Think messenger adapter checks the platform's signature or secret token.
2. The hub's conversation resolver (`Hub.resolveConversation`) decides where the message goes:
   - a direct message from an account **linked to this user** joins the **main chat**. That is the same conversation as the web app's Main, with the same memory and files. The account's thread and last-message time are recorded for messages Pilot sends first.
   - **anyone else**, and every group chat or bot, goes to `PairingGate`, which never calls a model.
3. The gate answers a stranger's direct message with a 6-digit code (valid for an hour, one per sender, at most 20 waiting). The owner enters the code in **Settings → Channels**. Because the code is shown only in the stranger's chat, entering it proves the owner can see that chat. The account is then linked and gets a "You're linked" message.

Accounts live in D1 (`channel_identities`, `pairing_requests`; migration `0002_channels`), so a later multi-user version can route by account before reaching a hub.

## Per-channel behaviour

Sub-agents have no channel registry in Think, so the policy is applied in `Chat.beforeTurn` from the turn's messenger context (`ctx.messenger`):

- Each platform's formatting rules are appended to the system prompt (`channels/policy.ts`). For example, no tables in Telegram, plain text in Messenger and X, short replies everywhere but email.
- Tools that need the owner's approval (connector tools under the `auto` or `always` policy) are left out of messenger turns, because messengers cannot show the approval prompt. The model is told to suggest the web app instead.

In the web app, messages that came from a messenger show "via Telegram" (and so on) above them.

## Done

| Part | Where |
|---|---|
| Linked accounts and pairing codes in D1 | `channels/identity.ts`, `packages/db` schema, migration `0002_channels` |
| Pairing gate: code for strangers in DMs, fixed reply in groups | `agents/pairing-gate.ts` |
| Resolver: linked DM → main chat, everything else → gate | `Hub.resolveConversation` |
| Per-platform instructions; no approval tools on messengers | `channels/policy.ts`, `Chat.beforeTurn` |
| Telegram connected from Settings: checks the token, registers the webhook with a fresh secret token, restarts the hub so the messenger mounts. Disconnect removes the webhook | `Hub.connectTelegram` / `disconnectChannel`, `channels/telegram.ts` |
| Settings → Channels: link by code, see who is waiting (names, never codes), linked accounts with last message time, unlink; connect or disconnect the Telegram bot | `ChannelsPanel.client.vue`, `pages/settings/channels.vue` |
| "via Telegram" label on messenger messages in the web chat | `PilotChat.client.vue` |
| Email in and out: Email Routing sends mail to the engine's `email()` handler, which hands it to the owner's hub (`onEmail`). The sender must pass Cloudflare's SPF/DKIM/DMARC checks (only the topmost result Cloudflare added counts, so forged headers further down are ignored), and must be the account address or one the owner added. Anything else is refused at SMTP time, and auto-replies, lists and bounces are ignored. The message (subject, new text without the quoted history, attachments saved to `/workspace/uploads/email/<date>/`) runs as a turn in the main chat, and the answer goes back with `reply()`: plain text (base64, so any characters survive), threaded with `In-Reply-To`/`References`, its own Message-ID, `Auto-Submitted: auto-replied` | `Hub.onEmail`, `channels/email.ts`, `channels/collect.ts`, `index.ts` `email()` |
| Settings → Channels → Email: Pilot's address and last mail once one arrives, allow more of your own addresses, setup steps | `ChannelsPanel.client.vue`, `Hub.linkEmailAddress` |
| WhatsApp (Cloud API), Facebook Messenger and X, each connected from Settings with a form per platform. Credentials are checked with the platform before saving (WhatsApp phone number, Page `/me`, X `users/me`). Meta platforms get a generated verify token; the callback URL and verify token are shown with copy buttons after connecting | `Hub.connectChannel` / `disconnectChannel`, `channels/webhooks.ts`, `ChannelsPanel.client.vue` |
| Webhook security: Meta `X-Hub-Signature-256` (HMAC-SHA256 with the app secret, hex) and X `x-twitter-webhooks-signature` (HMAC-SHA256 with the consumer secret, base64), compared in constant time before the adapter sees the body. The GET handshakes (Meta `hub.challenge` with the verify token, X CRC `response_token`) are answered by the engine's fetch handler, because Think's messenger runtime only accepts POST | `channels/webhooks.ts`, `Hub.messengerHandshake`, `index.ts` |
| Messages Pilot starts (`Hub.notifyOwner`): always into Main in the web app (and Main moves to the top of the chat list), plus one other app. The choice in Settings comes first, then every other linked account that can take a message now, most recently used first; a failed send falls through to the next and the reason is reported. WhatsApp and Messenger count only within their 24-hour reply window (with a 5-minute margin). Email counts once the owner has mailed Pilot from that address: it is sent with the Email Service `send_email` binding from Pilot's address (where the mail arrived) to the owner's own address only. Mail from the account address now records an email identity, so its recency counts. Settings → Channels → *Messages Pilot starts* sets the choice and sends a test | `channels/policy.ts` `windowOpen` / `noticeTargets`, `channels/email.ts` `noticeSubject` / `sendErrorText`, `Hub.notifyOwner` / `setNoticePreference` / `sendTestNotice` |
| Tests:<br>• unit: policies, codes; email sender checks (DMARC, aligned DKIM/SPF, forged lower headers), automated mail, quote stripping, HTML to text, reply MIME (threading, encoding), attachment names, reply text collection; Meta and X signatures (valid, tampered, wrong secret, missing), handshakes; reply windows, notice targets and fallback order; notice subjects and Email Service error texts<br>• integration: email refused for forged and unlinked senders, auto-replies ignored, adding addresses (not someone else's)<br>• integration: codes reused until used, single use, expiry, wrong codes, an account linked to someone else stays put, cap on waiting requests and no codes in the list; the gate's replies; routing (stranger → gate, linked DM → main, groups and bots → gate, another user's hub refuses); overview and unlink; connect form validation, handshakes refused when not configured, the WhatsApp/Messenger/X adapters construct inside workerd, a test notice lands in Main; an email notice goes from Pilot's address to the owner's, and a failed send falls back with a readable reason | `test/policy.test.ts`, `test/email.test.ts`, `test/webhooks.test.ts`, `test/integration/channels.test.ts` |

Email verified locally with `wrangler dev`'s email simulator and a real model. A mail from the owner got the reply "email pong", threaded. A mail with a `.txt` attachment and quoted history: the quote was dropped, the file was saved and read, and the reply listed its contents. A mail from a stranger was refused ("This address does not accept mail from you"). In the web app both exchanges show in Main as "via email". One bug was found this way: `setReject` crosses RPC to the original message and must be awaited, otherwise the mail is accepted anyway.

Verified locally (`pnpm preview`): the Channels tab, a fake token rejected by Telegram ("Unauthorized"), linking a pending request by code and unlinking it through the dialog, and the hub restart after a channel change (the open web chat reconnected by itself).

## Setup: Telegram

1. In Telegram, message **@BotFather**, send `/newbot`, choose a name and a username ending in `bot`. Copy the token.
2. In NuxPilot (the deployed app, not localhost: Telegram only delivers to public https), open **Settings → Channels → Telegram → Connect**, paste the token, **Connect bot**.
3. Message your bot. It answers with a code. Enter it under **Link an account**.
4. Talk to Pilot in Telegram. The conversation is the web app's Main chat.

Alternatively, set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` and `TELEGRAM_WEBHOOK_SECRET` as Worker secrets on the engine, and register the webhook yourself with that secret. Settings then shows Telegram as "set by Worker secrets" and can't change it.

## Setup: email

1. You need a domain on Cloudflare. In the dashboard, open the domain → **Email** → **Email Routing** and enable it. Cloudflare adds the MX and SPF records.
2. Under **Routing rules**, create a custom address such as `pilot@yourdomain`, action **Send to a Worker**, Worker **nuxpilot-engine**.
3. Email that address from the address you signed up with. Pilot replies in the same thread. To use another of your addresses, add it under Settings → Channels → Email.

Replies use Email Routing's `reply()`, so no extra setup is needed for them.

To let Pilot **start** mail (reminders, finished jobs) as well, enable Email Sending on the same domain: in the dashboard under **Email → Email Sending**, or `wrangler email sending enable yourdomain`. Cloudflare adds the DKIM and SPF records. Then choose **Email** under *Messages Pilot starts*, or leave it on Automatic, and press **Send a test**. If sending isn't enabled yet, the test says so and what to run. Pilot only ever sends to your own addresses (the account's or ones you added), from the address your mail reached.

## Setup: WhatsApp

1. At developers.facebook.com, create a **Business** app and add the **WhatsApp** product. The test number works; you can add your own number later.
2. In Business settings, create a **System User**, give it the app with full control, and generate a permanent token with `whatsapp_business_messaging`. (The temporary token on the API Setup page expires within a day.)
3. In NuxPilot, **Settings → Channels → WhatsApp → Connect**: the token, the **Phone number ID** (WhatsApp → API Setup, the ID under the number, not the number) and the **App secret** (App settings → Basic).
4. Back in the app: **WhatsApp → Configuration → Webhook**. Paste the callback URL and verify token that NuxPilot now shows, verify, and subscribe to the `messages` field.
5. Message the number from your phone and enter the code under **Link an account**.

## Setup: Facebook Messenger

1. You need a Facebook Page for Pilot. At developers.facebook.com, create a **Business** app and add **Messenger**.
2. Under **Messenger → Settings**, connect the Page and generate a **Page access token**.
3. In NuxPilot, **Settings → Channels → Messenger → Connect** with that token and the **App secret**.
4. Under **Webhooks**, paste the callback URL and verify token, and subscribe the Page to `messages`.
5. While the app is in development mode only people with a role on the app can message the Page. For a personal assistant that is enough, and no app review is needed.
6. Message the Page and enter the code under **Link an account**.

## Setup: X

The X API is pay-per-use: every DM read or sent costs credits. Check the current pricing on developer.x.com before connecting.

1. At developer.x.com, create a project and app with **OAuth 2.0 user authentication** and the scopes `dm.read`, `dm.write`, `tweet.read`, `users.read` (plus `offline.access` for a refresh token).
2. In NuxPilot, **Settings → Channels → X → Connect**: the **API key secret** (it signs webhooks), and either a user access token for Pilot's account, or the client ID, client secret and a refresh token so the token is refreshed automatically.
3. Register the callback URL as an **Account Activity** webhook and subscribe Pilot's account to it. The CRC check is answered automatically.
4. DM Pilot's account from yours (your DMs must be open to it) and enter the code under **Link an account**.

## Notes

- **The SDK's `replyToEmail` is not used.** It gives every reply the same Message-ID (built from the agent id and the *sender's* domain), which mail clients can treat as duplicates. `buildReply` makes the MIME itself.
- An email turn holds the inbound mail open until the model has answered, because `reply()` only works while the email event is alive. Long tool runs by email could hit that limit; the web app and messengers do not have it.

- **Where channel settings are stored.** Think reads `getMessengers()` synchronously, before the hub's `onStart`, so bot tokens cannot come from D1 through the async credentials envelope. They are kept in the hub Durable Object's own SQLite (`channel_config`). Only the engine can reach that storage. Since Phase 7, rows with tokens are sealed with the credentials key and opened at start in `configureChannels()` (see PHASE7.md, Secrets at rest).
- Messengers mount once per hub start, so a channel change restarts the hub (`ctx.abort`). Open web tabs reconnect by themselves.
- `TELEGRAM_ALLOWED_USER_IDS` is gone: pairing replaces it.
- **Reply windows.** WhatsApp and Messenger only let a business message someone freely for 24 hours after their last message; after that WhatsApp needs approved templates and Messenger needs message tags. Pilot does not send templates or tags, so outside the window a notice goes to another linked app (email has no window) or stays in the web app.
- Locally, `wrangler dev` simulates the `send_email` binding: the mail is logged and its text saved under `.wrangler/tmp/email/`, nothing is sent.
- **Nothing calls `notifyOwner` yet except the test button.** Schedules and missions (Phase 4) are its first real users.
- WhatsApp, Messenger and X are built and tested locally (signatures, handshakes, adapters starting in workerd, connect validation) but not yet against the real platforms: that needs your Meta app and X developer app.
- Group chats are not answered (the gate says "I only answer direct messages"). An allow-listed group agent is in PLAN.md and is left for later.

## Remaining for Phase 3

- Testing against the real platforms on the deployed app: Telegram, email on your domain (receiving, and sending once Email Sending is enabled), WhatsApp, Messenger, X.

Left for later: an allow-listed group agent (PLAN.md).
