# Channels: messaging apps and email

You can talk to Pilot from **Telegram, Discord, Slack, WhatsApp, Facebook Messenger and email** as well as the web app. Every channel shares the same conversation (**Main**), memory and files as the web app. Something you tell Pilot on Telegram is known in the web app, and the other way round.

Open **Settings → Channels**.

## How it works: connect, then link

Each channel has two steps:

1. **Connect** the bot (or app, or address): you create it on the platform and give NuxPilot its token. Now Pilot can use that platform.
2. **Link** your own account: you message the bot, it replies with a **6-digit pairing code**, and you type that code under **Link your account** at the top of the Channels page. Now Pilot knows that account is you.

Only linked accounts reach Pilot. **Anyone else who messages the bot only gets a pairing code** and never reaches the AI. The code appears only in their chat, so only someone who can see that chat could link it. Only link accounts you recognise. Codes last an hour.

Pilot only answers **direct messages**. In group chats it replies "I only answer direct messages".

The Channels page also shows:
- **Waiting**: who has messaged and is waiting for a code to be entered (names only, never the codes). While a connected app has no linked account, the page checks every few seconds for your message.
- **Linked accounts**, with when each last messaged, and an **Unlink** button.
- **Health** under each connected channel: when the last message arrived, whether the platform verified the address, messages that were refused (usually a wrong secret), and sends that failed. "Nothing received yet" usually means the webhook isn't set up on the platform's side.

> All tokens and secrets you enter are encrypted and stored in your engine only. They are never shown again. To change one, press **Update** (or **Replace bot** for Telegram).

**Disconnect** stops the bot receiving messages and deletes its token. Linked accounts stay linked for when you reconnect.

---

## Telegram (easiest: about 5 minutes)

1. In Telegram, open **@BotFather** and send `/newbot`.
2. Give it a display name (for example "Pilot") and a username that ends in `bot` (for example `my_pilot_bot`).
3. BotFather sends a token like `123456789:AAH…`. Copy it.
4. In NuxPilot: **Settings → Channels → Telegram → Connect**, paste the token, press **Connect bot**. NuxPilot checks the token and points the bot at your NuxPilot.
5. Press **Open @your_bot** at the top of the page (or find the bot in Telegram) and send it "hi".
6. It replies with a 6-digit code. Type it under **Link your account** and press **Link**. The bot says you're linked.

Telegram extras:
- **Photos, voice notes and files** you send are understood: photos go to the model, voice notes are transcribed, and files are saved to Files under `uploads/telegram/`.
- **Approve buttons**: when Pilot wants to use a connector tool that needs your approval, Telegram shows **Approve** and **Deny** buttons. Approvals expire after 24 hours.
- **Voice replies**: under **Voice replies (Telegram)**, choose **Off**, **When I send a voice note**, or **Always**, and a voice (Luna, Asteria, Athena, Orion, Apollo or Arcas). **Send a sample** sends one to your Telegram. Voice replies cost a little per reply (Workers AI).
- Pictures Pilot generates are sent as photos, and **Export → Send to me** can send files to your Telegram.
- Telegram shows a **/** menu of the chat commands (below).

## Discord (about 10 minutes)

1. Go to **discord.com/developers/applications** and press **New Application**. Name it Pilot.
2. Open **Bot**, press **Reset Token**, and copy the token. No intents need turning on. The token is the only value you need: ignore the Application ID, Public Key and Client Secret, and leave **Interactions Endpoint URL** alone, because NuxPilot fills it in.
3. In NuxPilot: **Settings → Channels → Discord → Connect**, paste the token, press **Connect Discord**. NuxPilot adds the `/ask` command and points Discord at your NuxPilot for you.
4. On the Discord card, press **Add Pilot to a server**. A private server just for you is fine (in Discord: **+** → **Create My Own** → **For me and my friends**).
5. In that server, click Pilot in the member list and send it a message from there. If Discord won't let you, right-click the server icon, open **Privacy Settings** and allow direct messages.
6. In the DM, type `/ask hello` and pick the **/ask** command from the menu that pops up. Pilot replies with a code. Type it under **Link your account**.
7. After linking you can message Pilot normally in the DM, as well as with `/ask`.

**How fast are DMs?** By default NuxPilot checks your DM every few seconds while you're chatting and about every 45 seconds when it's quiet, so the first reply after a quiet spell can take up to a minute to start. This uses almost none of your Cloudflare plan. `/ask` always answers straight away.

**Pilot answers only in your own direct messages with it**, never in a server's channels, group chats or other people's DMs, where others could read the answer.

**Instant DMs (always connected)** keeps a connection to Discord open all the time, so DMs are answered instantly. It uses about 80% of the Durable Object time included in the Workers Paid plan, so you may pay a little extra (roughly up to $3 a month). NuxPilot asks before turning it on, and you can turn it off at any time.

## Slack (about 15 minutes)

You need a Slack workspace where you can add apps. A free workspace of your own is fine.

1. In NuxPilot: **Settings → Channels → Slack → Connect**, then press **Copy app manifest**. It already contains your NuxPilot's address.
2. Go to **api.slack.com/apps** → **Create New App** → **From a manifest**. Pick your workspace, paste the manifest (JSON), and create the app.
3. Slack may warn that the Request URL isn't verified yet. That's expected.
4. Open **Install App** → **Install to Workspace** → **Allow**.
5. Copy the **Bot User OAuth Token** (OAuth & Permissions, starts with `xoxb-`) and the **Signing Secret** (Basic Information → App Credentials → Show) into the NuxPilot form, and press **Connect Slack**.
6. Back in Slack, open **Event Subscriptions**. If the Request URL shows a warning, press **Retry**. It should now say **Verified**.
7. In Slack, find Pilot under **Apps** in the sidebar and send it a message. Type the code it replies with under **Link your account**.

## WhatsApp (about 30–45 minutes)

WhatsApp uses Meta's WhatsApp Cloud API. You need a Facebook account and a phone with WhatsApp.

**You don't need a registered company.** Meta asks for a **business portfolio**, which is just a folder for your app. You can create a free one in step 2, and leave verifying it for later.

> **Meta's rules on AI assistants.** Meta's WhatsApp terms restrict general-purpose AI assistants in many countries, and Meta decides who that covers. It could block the number you use. Use Meta's free test number rather than one you rely on.

1. Go to **developers.facebook.com** and register as a developer if you haven't already.
2. If you don't have a business portfolio, go to **business.facebook.com** and press **Create a business portfolio** (it may be in the drop-down at the top left). Give it a name without special characters, and confirm the email Meta sends you.
3. At **developers.facebook.com/apps**, press **Create App**. Enter a name and your email, choose the use case **Connect with customers through WhatsApp**, then pick your business portfolio. (If it says **No businesses available**, do step 2 and reload the page.) Press **Next** through the rest, then **Create app**.
4. On the page that opens, press **Start using the API**. This takes you to **API Setup**. (To get back later: **Use cases** → **Customize** → **API Setup**.)
5. If no account is connected yet, press **Create a WhatsApp Business account**. Under **From**, choose Meta's test number. Under **To**, add your own mobile number and confirm it with the code you're sent.
6. Copy the **Phone number ID** from API Setup. For the **WhatsApp Business Account ID**, go to **business.facebook.com/settings → WhatsApp accounts**, click your number, and open the **Messaging accounts** tab.
7. Open **App settings → Basic**, press **Show** next to **App secret**, and copy it.
8. Go to **business.facebook.com/settings** and open **System users**. Add one with the **Admin** role, press **Assign assets**, and give it full control of your app and your WhatsApp account. Reload the page, or the next step may say the user has no role on the app.
9. Press **Generate token** and choose your app. For expiration, pick **Never** if it's offered. Otherwise pick **60 days**, and put a new token into NuxPilot before it runs out. Tick **whatsapp_business_messaging**, **whatsapp_business_management** and, if it's listed, **business_management**. Copy the token: it's shown once. (The temporary token on API Setup stops working within hours.)
10. In NuxPilot: **Settings → Channels → WhatsApp → Connect**. Fill in the four values and press **Connect WhatsApp**. With the account ID filled in, NuxPilot sets the webhook and switches on messages for you.
11. Message the WhatsApp number from your phone. Type the code it replies with under **Link your account**.

**If connecting said the webhook wasn't set:** in your Meta app, open **Use cases → Customize → Configuration**. Paste the **Callback URL** and **Verify token** from NuxPilot's WhatsApp card and save. Then subscribe to the **messages** field.

**If no reply comes:** check your own number is in the **To** list on API Setup. Meta may also hold back real messages until the app is published. Copy the **Privacy policy** and **Data deletion** addresses from NuxPilot's WhatsApp card into **App settings → Basic** and save. Then press **Publish** in the app's left menu.

> **The 24-hour window.** WhatsApp lets a business message you freely only within 24 hours of your last message. Outside that window Pilot can't start a conversation on WhatsApp (that needs approved templates), so reminders and finished jobs go to another linked app, or stay in the web app. Replying to you is never affected.

## Facebook Messenger (about 30 minutes)

You need a **Facebook Page** for Pilot to answer as (create one at facebook.com/pages/create; any category works).

1. At **developers.facebook.com/apps**, press **Create App** and choose the use case **Engage with customers on Messenger from Meta**. If you made an app for WhatsApp, you can try adding this use case to it instead; Meta greys out combinations it doesn't allow. If it asks for a business portfolio and you have none, create a free one at **business.facebook.com** first.
2. In the app, open **Use cases**, press **Customize** on the Messenger one, and open its **Messenger API settings**.
3. Under **Generate access tokens**, press **Connect**, choose your Page and allow what it asks. Then generate the Page's token and copy it.
4. In NuxPilot: **Settings → Channels → Messenger → Connect** with the **Page access token** and the **App secret** (App settings → Basic). The **App ID** is optional: fill it in only if connecting says it couldn't find it.
5. Press **Connect Messenger**. NuxPilot sets the webhook and subscribes your Page for you.
6. Message your Page from your own Facebook account (messenger.com or the Messenger app). Type the code it replies with under **Link your account**.

**If connecting said one step is left:** in the same Messenger API settings, press **Add Subscriptions** next to your Page and tick **messages**. (Meta's Page tokens often can't do this for you.)

**If connecting said the webhook wasn't set:** in the same Messenger API settings, under **Configure webhooks**, paste the **Callback URL** and **Verify token** from the card and save. Then press **Add Subscriptions** next to your Page and tick **messages**.

**If no reply comes:** Meta may hold back real messages until the app is published. Copy the **Privacy policy** and **Data deletion** addresses from NuxPilot's Messenger card into **App settings → Basic**, add an app icon (512 to 1024 pixels square; your NuxPilot address followed by `/icon-512.png` is one you can download) and save. Then press **Publish** in the app's left menu.

You don't need Meta's App Review. Without it, only people with a role on the app (you) can use it, which is all a personal assistant needs. Messenger has the same 24-hour window as WhatsApp for messages Pilot starts.

> **Looking for X (Twitter)?** It isn't offered at the moment, because X is changing how direct messages work.

## Email (about 20 minutes, needs a domain on Cloudflare)

1. In the Cloudflare dashboard, open **Compute → Email Service → Email Routing**. Press **Onboard Domain**, choose your domain and press **Done**. Cloudflare adds the DNS records. (Use a domain that doesn't already receive mail somewhere else: Cloudflare refuses one that does.)
2. Click the domain, open the **Routing Rules** tab and press **Create routing rule**. Enter an address such as `pilot` for your domain, set the action to **Send to a Worker**, choose **nuxpilot-engine** (NuxPilot's engine) and press **Save**.
3. Open **Email Service → Email Sending**, press **Onboard Domain**, choose the same domain and press **Done**, so Pilot can start emails to you (reminders, finished jobs, exports) as well as reply. The DNS records usually take 5 to 15 minutes to work.
4. Email that address from **the email address you signed up to NuxPilot with**. Pilot replies in the same thread within a moment, and the address appears on the Email card.

- Put Pilot's address in **To**, not Cc. Pilot ignores mail it's only copied in on, mail more than a day old, and a second copy of the same email.
- To email Pilot from another address of yours, type it on the Email card and press **Add**. The card then shows a 6-digit code: send Pilot an email **from that address** with the code as the subject. A wrong code ends the attempt, so you'd add the address again. Added addresses show under **Linked accounts**, where **Unlink** removes one. Pilot then refuses mail from that address.
- Mail from anyone else, or mail that fails the SPF, DKIM or DMARC checks, is refused. Auto-replies, mailing lists and bounces are ignored.
- Attachments are saved to Files under `uploads/email/`.
- Pilot only ever sends email to your own addresses.

---

## Chat commands

In any messaging app, these are answered without using the AI:

| Command | What it does |
|---|---|
| `/new` | Starts a fresh conversation. The old one is kept in the web app as "Main until <date, time>". |
| `/stop` | Stops what Pilot is doing |
| `/status` | Model, spending and what's running |
| `/usage` | Spending today and this month |
| `/tasks` | Your scheduled reminders and tasks |
| `/model` | Which model Pilot is using |
| `/help` | What Pilot can do there |

If Pilot is busy, your messages wait and are then answered in order, commands and questions alike. `/stop` works straight away, and cancels what you sent before it.

**In Slack, type a space before the slash**, for example a space and then `/stop`. Slack keeps messages that start with `/` for its own commands, so without the space Pilot never gets them. If Slack suggests one of its own commands, such as "Edit this channel's topic", don't press Enter: delete the text and start with a space.

## Links and pictures

Pilot's messages show links without a preview card in Telegram, Slack, Discord and WhatsApp, and pictures from other websites as links. To make a preview the app opens the address, and a malicious page could try to get your details into one. Pictures Pilot makes for you still arrive as pictures. Messenger always makes its own previews: apps can't turn them off.

## Messages Pilot starts

Reminders, finished tasks and research results always appear in **Main** in the web app (and as push notifications, if you turned them on). Pilot can also send them to **one** messaging app. Under **Messages Pilot starts**, choose:
- **Automatically (where you last messaged from)**: the default.
- **Web app only**.
- A specific app, or **Email**.

If the chosen app can't take it (for example, outside WhatsApp's 24-hour window), Pilot tries the app you used most recently. Press **Send a test** to check. It says where the test went, and why if something failed.

## What's different in messaging apps

- Answers are shorter and formatted for the app (no tables on Telegram, plain text on Messenger). Email answers can be longer.
- Tools that need you to press **Approve** aren't available, except connector tools on Telegram, which get Approve and Deny buttons. Pilot suggests using the web app instead.
- Writing skills is only possible in the web app.
