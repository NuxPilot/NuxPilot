# Privacy and your data

NuxPilot runs on **your own Cloudflare account**. Your chats, memory and files are stored there, and nowhere else. The people who make NuxPilot never receive any of it: there's no account with us and no usage tracking. The only thing that ever reaches us is the update check described below, which sends just the version number you're running.

This page explains what's stored, which outside services see what, and how to export or delete it.

## What's stored, and where

Everything lives in your Cloudflare account:

| What | Where in Cloudflare |
|---|---|
| Your owner account, sign-in sessions and passkeys | D1 database `nuxpilot-db` |
| Settings, chosen models, budget and usage records, ratings (thumbs up and down), memory and its history, share links, an activity log of Pilot's actions, access keys for other apps (stored only as a fingerprint) | D1 database `nuxpilot-db` |
| Linked channel accounts, and **pairing requests**: the app user id and name of anyone who messaged Pilot from an account that isn't linked | D1 database `nuxpilot-db` |
| Chats and their messages, Pilot's notes, tasks, reminders, skills, projects, search index of your documents | Durable Objects of the `nuxpilot-engine` Worker |
| Your workspace files, pictures Pilot made, attachments, research reports | R2 bucket `nuxpilot-files` |
| API keys, bot tokens, connector sign-ins, your ChatGPT sign-in, push keys | Encrypted with your own key before they're stored (see [Security](18-security-backup-updates.md)) |

Cloudflare decides which data centre holds the data, usually one near where it was first created. NuxPilot doesn't pin your data to a particular region.

### Logs

The Workers have Cloudflare's logs switched on, so you can see errors in the dashboard (**Workers & Pages → the Worker → Logs**). Logs show requests and errors, and are kept for a few days under Cloudflare's own retention rules. If you turned on agent tracing in Cloudflare's Observability settings, traces of model and tool calls are kept the same way, and may include parts of what was said.

## Which outside services see what

Pilot can only do its job by sending some of your data to other services. Each one only sees what it needs:

| Service | What it sees | When |
|---|---|---|
| **Cloudflare** | Everything above, because it hosts it | Always |
| **Your chosen AI model** (Cloudflare Workers AI, DeepSeek, Anthropic, OpenAI, Google, or another provider you add) | The chat messages, memory, instructions and file contents needed to answer each message | Every reply, task and research job |
| **The provider whose API key you enter** | The key itself, to ask which models it can use | When you paste a key, or open a model setting that has one |
| **OpenAI, through your ChatGPT account** | The same as your model, sent straight to OpenAI under your own account. NuxPilot gets your account's email address and the list of models, not your ChatGPT conversations | Only if you connect your ChatGPT plan in **Settings → Model** |
| **Cloudflare AI Gateway** | The same as your model, for every model that isn't a Cloudflare one, including with your own key. Not with a ChatGPT plan | Only if you choose such a model |
| **Messaging apps** (Telegram, Discord, Slack, WhatsApp and Messenger from Meta) | The messages you exchange with Pilot in that app | Only for channels you connect |
| **Email** (Cloudflare Email Routing, and the other person's email provider) | The emails you send Pilot and its replies | Only if you set up email |
| **Basic web search**: Wikipedia (and its Current events pages), Global Voices, Hacker News (its search is run by Algolia) and MET Norway for weather | The search words Pilot uses. MET Norway gets the position of the town you ask about | When Pilot searches and neither of the next two answers |
| **Firecrawl** | The search words Pilot uses, under your own Firecrawl account | Only if you connect it in **Settings → Web search** |
| **Cloudflare web search**, and the search provider behind it (Ceramic.ai unless you choose another) | The search words Pilot uses | Only while your Cloudflare AI Gateway has credits. To find out, NuxPilot sends the search to Cloudflare first |
| **Websites Pilot visits** | That someone visited, from Cloudflare's network. Pilot's browser is only signed in to sites you signed in to yourself in Live View, and it forgets those sign-ins when it closes | When Pilot reads or browses a page |
| **Connectors** (MCP servers you add) | What Pilot sends to that tool | Only connectors you add |
| **Your browser's push service** (Google, Apple, Mozilla or Microsoft) | That a notification was sent. The message itself is encrypted so the push service can't read it | Only if you turn notifications on |
| **Anyone with a share link** | The chat you shared | Until the link expires or you delete the chat |

Each of these services has its own privacy policy. Read the policy for any service you connect, especially your AI model provider: check whether it keeps your messages and whether it uses them for training.

Ways to keep more private:
- Use **Cloudflare Workers AI** models, so your messages stay with Cloudflare.
- Connect only the channels you need.
- Switch off tools you don't want under **Settings → Tools** (for example web search or the browser).
- Give share links an expiry date.

## If you run it in Docker

Everything in the tables above that says D1, Durable Objects or R2 is then in the Docker volume `nuxpilot-data` on your own machine. Deleting that volume deletes all of it. See [Run NuxPilot in Docker](22-docker.md).

## The update check

To tell you when a new version is out, NuxPilot fetches a small file from the NuxPilot project's page on **GitHub** at most every 6 hours, when you have the app open. The request includes the version you're running (for example `?v=1.3.0`).

- Nothing else is sent: no chats, settings, names, email addresses or account details.
- No id is sent, so different copies can't be told apart or followed over time.
- The request comes from Cloudflare's network, not from your own internet connection, so it doesn't reveal your IP address. In Docker it comes from the computer NuxPilot runs on.

To switch the check off, add `"updateCheck": false` to `.nuxpilot/settings.json` and run `pnpm nuxpilot deploy`. For a copy made with `--name pilot-test`, the file is `.nuxpilot/pilot-test/settings.json` and the command is `pnpm nuxpilot deploy --name pilot-test`. In Docker, put `NUXPILOT_UPDATE_CHECK=off` in `.env` and run `docker compose up -d`. You then won't see "Update available" notices.

## Export your data

**Settings → Backup → Download export** gives you a zip of your settings, memory, tasks, skills, projects, chats (including readable Markdown) and workspace files. It never includes keys, tokens or passwords. See [Security, backup and updates](18-security-backup-updates.md).

## Delete your data

### Delete particular things

| To delete | Do this |
|---|---|
| One chat and its history | Chat menu → **Delete**. Shared links to it stop working. |
| A chat's messages but not the chat | Chat menu → **Clear chat** |
| Something Pilot remembers | Edit **Personalise → Memory** and press **Save memory**. Earlier versions stay in **Learned → Memory changes**, so you can undo it. |
| A file | **Files** → the bin button |
| A linked messaging account | **Settings → Channels → Linked accounts → Unlink** |
| A channel | **Disconnect** on its card. This also deletes its token. |
| A passkey or access key | **Settings → Security** or **Settings → API & MCP** |
| Your ChatGPT sign-in | **Settings → Model → OpenAI → My ChatGPT plan → Disconnect**. This also ends the connection at OpenAI. |
| Your Firecrawl sign-in | **Settings → Web search → Disconnect**. This also ends the connection at Firecrawl. |
| The Cloudflare usage token | **Settings → Usage → Disconnect** |

### Delete everything

To remove NuxPilot and all its data completely, delete its parts from the Cloudflare dashboard. Download an export first if you might want anything back.

1. **Workers & Pages** → `nuxpilot-web` → **Settings** → **Delete**.
2. **Workers & Pages** → `nuxpilot-engine` → **Settings** → **Delete**. This also deletes its Durable Objects: all chats, memory, tasks and skills.
3. **Storage & Databases → D1** → `nuxpilot-db` → **Settings** → **Delete**.
4. **R2 Object Storage** → `nuxpilot-files`: delete all the objects, then delete the bucket.
5. Optional: **Workflows** → delete `nuxpilot-research` and `nuxpilot-reflection` if they're still listed.
6. Tidy up outside Cloudflare:
   - delete the bots or apps you made on Telegram, Discord, Slack and Meta;
   - remove the email routing rule;
   - revoke any API keys you made for Pilot at DeepSeek, Anthropic, OpenAI or Google;
   - remove NuxPilot in ChatGPT under **Settings → Usage**, if you connected your plan;
   - delete the Cloudflare analytics token if you made one.

Data that outside services already received, such as messages in Telegram or with your AI provider, follows that service's own rules. Delete it there if you need to.

## The public privacy pages

Your NuxPilot has two pages anyone can open without signing in: `/privacy` and `/data-deletion`. Meta asks for them before you can publish a WhatsApp or Messenger app. They describe what NuxPilot stores in general terms, and don't show your name, email address or any of your data. Read them before you publish: they speak for you as the person running this copy.

## If you use NuxPilot for work

If you use NuxPilot only for yourself, data protection law mostly doesn't apply to your personal use.

If you use it for work, for example answering customers on WhatsApp or by email, **you** are responsible for the personal data of the people involved. Under the UK and EU GDPR that makes you the "data controller". In practice:

- Tell people they're talking to an AI assistant, and which services handle their messages (the table above helps).
- Choose an AI model provider whose terms suit business use, and sign its data processing agreement if it offers one.
- Delete conversations and files you no longer need, using the steps above.
- If someone asks for their data or asks you to delete it, find it in their chat and in memory, then export or delete it. Unlink their account under **Settings → Channels** too.

This page is general information, not legal advice.
