# Changelog

What changed for the people who use NuxPilot, newest first. Versions below 1.0.0 are the beta. [How to update](docs/user/18-security-backup-updates.md#updating).

## Unreleased

## 0.12.3 (2026-12-31)

**Security**
- Messages, emails and web pages built to be slow to read can no longer freeze Pilot or the chat page. A message ending in a list of about 30 attachments could be enough.

**Fixed**
- Emails and pages that show HTML code as text (`&lt;br&gt;`) reach Pilot as written.

## 0.12.2 (2026-12-31)

**Security**
- Docker: updated the package that handles live connections (`ws`), which could be made to crash or run out of memory. Installs on Cloudflare weren't affected.

## 0.12.1 (2026-12-31)

**Changed**
- Setup waits until your new address answers steadily, and shows fewer warnings that don't matter. The setup page says where to find the setup token.
- When Pilot isn't allowed to open a web address, the chat shows which one: "Read https://… blocked for safety".

**Fixed**
- A reply no longer stops with "Cannot read properties of undefined (reading 'length')" when Pilot tries to open a web address it wasn't shown. A chat where this happened works again after the update.

## 0.12.0 (2026-12-30)

**New**
- Pilot can use a model on your own computer, with LM Studio, Ollama or another OpenAI-compatible server: Settings → Model → My own server. Best with Docker; on Cloudflare the server needs a public https address. See [Models](docs/user/04-models.md#use-a-model-on-your-own-computer).
- A chat that grows too long for its model carries on with a summary of the older part, when NuxPilot knows how much the model takes in. For a model you already use, press **Save and test** once to turn this on.

**Fixed**
- When Pilot says it saved a file or a memory but didn't, it now tries once more, and otherwise a note under the reply tells you.

## 0.11.0 (2026-12-29)

**New**
- Pilot can use your ChatGPT Plus or Pro plan instead of an API key: Settings → Model → OpenAI → My ChatGPT plan. A free ChatGPT account doesn't work. See [Models](docs/user/04-models.md#use-your-chatgpt-plan).

**Fixed**
- Docker: Pilot can search the web. It was never given the search tool there, even with Firecrawl connected.
- Docker: model settings no longer offer Cloudflare's models, and Pilot no longer tries a browser. Neither works there.

## 0.10.1 (2026-12-29)

**Changed**
- New installs, and updates with Docker, now get the latest release instead of the newest code. The [install](docs/user/01-install.md) and [Docker](docs/user/22-docker.md) guides have the new command.

## 0.10.0 (2026-12-29)

**New**
- Settings → Security: change your password, see which devices are signed in, and sign them out.
- Keys for other apps can have an end date. New ones last a year unless you choose otherwise.

**Security**
- Email: stricter checks on who a message is from. Pilot must be in **To** (not Cc), and ignores mail over a day old or sent twice. Another address of yours is added by emailing a code from it.
- Discord: Pilot answers only in your own direct messages with it, not in group chats or other people's DMs.
- A message waiting behind yours can no longer be answered as if you had written it.
- After reading outside content, Pilot opens only web addresses it was shown, so a page can't trick it into sending your details out inside one.
- Pictures from other websites show as links, in chats and exports, and pages can't load anything from other websites.
- New skills are first tested without your secrets. Read the code, then press **Run tests again**.
- Telegram: an approval shows everything the tool would be sent.
- A key without **Chat** can schedule reminders, but no longer tasks.
- Telegram, Slack and Discord: links in Pilot's messages have no preview card, because making one opens the address.
- Strangers messaging Pilot can no longer keep you from getting a code to link an account.
- Docker: skills and connectors can't open addresses on your home network unless you [allow it](docs/user/22-docker.md#safety), and behind a proxy one visitor's wrong passwords no longer lock everyone out.

## 0.9.0 (2026-12-29)

**New**
- NuxPilot has its own logo, colours and fonts, in the app, its icons and the files you export. If you installed it on your phone, the old icon can stay until you remove it and add it again.

## 0.8.2 (2026-12-28)

**Fixed**
- Setup and sign-in keep what you typed while the page was still loading.

## 0.8.1 (2026-12-28)

**Security**
- Email: a message with a malformed "From" line could be taken for one of yours. Pilot now answers only when the line names one address, and the mail server's check was for that address's domain.

**Better**
- Updated the parts NuxPilot is built on.

## 0.8.0 (2026-12-28)

**New**
- Run more than one copy on the same Cloudflare account, such as a test copy beside your own: `pnpm nuxpilot setup --name pilot-test`.
- `pnpm nuxpilot update` moves you to the latest release, and the sidebar says when there is one.
- Exports carry your settings: Pilot's name, timezone, tool rules, browser sites, spending limits, where notices go, voice replies, and which models you use (never a key).
- Exports can be up to 1.5 GB (it was 80 MB).

**Better**
- Imported chats keep their dates, order and previews.
- Setup shows which Cloudflare account it's using, and asks before it touches a NuxPilot that this folder didn't make.
- An export names any file it couldn't read.
