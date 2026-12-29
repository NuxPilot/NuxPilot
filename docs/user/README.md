# NuxPilot user guide

> **NuxPilot is in beta.** Things may still change or break before version 1.0.0. Download an export (Settings → Backup) before you update.

NuxPilot is a personal AI assistant that runs on your own Cloudflare account. Only you can use it.
You chat with it in the web app, and it can also answer you on Telegram, Discord, Slack, WhatsApp, Messenger and email.
It remembers what matters to you, works with your files, runs reminders and scheduled jobs, researches topics in the background, writes its own tools ("skills"), and learns from your feedback.

Your assistant is called **Pilot** until you rename it. This guide says "Pilot" throughout. If you renamed yours, read that as your assistant's name.

## Start here

1. [Install NuxPilot](01-install.md): put it on your Cloudflare account (about 30 minutes, done once).
2. [First steps](02-first-steps.md): create your owner account, find your way around, and work through the Getting started checklist.
3. [Chatting](03-chatting.md): everything the chat window can do.

## Guides

| Guide | What it covers |
|---|---|
| [Chatting](03-chatting.md) | Sending messages, attachments, editing, retrying, chats, projects, search |
| [Models](04-models.md) | Choosing which AI model Pilot uses, backups, your own API keys, your ChatGPT plan |
| [Personalise and memory](05-personalise-and-memory.md) | Renaming Pilot, standing instructions, what Pilot remembers and how to change it |
| [Channels](06-channels.md) | Talking to Pilot from messaging apps and email, with setup steps for each |
| [Tasks, reminders and research](07-tasks-and-research.md) | Scheduled jobs, reminders and long research reports |
| [Files and projects](08-files-and-projects.md) | Your workspace, document search, and grouping work into projects |
| [Skills](09-skills.md) | Small tools Pilot writes and tests, and you approve |
| [What Pilot learned](10-learned.md) | The nightly review, rules, and memory history |
| [Tools and safety](11-tools-and-safety.md) | What Pilot may do by itself, approvals, and the safety check on outside content |
| [Run NuxPilot in Docker](22-docker.md) | Running it on your own computer or server instead of Cloudflare (beta) |
| [Web search](21-web-search.md) | The three levels of web search, what they cost and how to set them up |
| [Connectors](12-connectors.md) | Plugging other services (MCP servers) into Pilot |
| [Browser](13-browser.md) | Pilot's own web browser, Live View, and limiting which sites it opens |
| [Sharing and exporting](14-sharing-and-export.md) | Public links to chats, and downloading chats and reports as PDF, Word and more |
| [Install as an app and notifications](15-app-and-notifications.md) | Putting NuxPilot on your phone or desktop, and push notifications |
| [Use NuxPilot from other apps](16-api-and-mcp.md) | Access keys, MCP for Claude, ChatGPT and Cursor, and the OpenAI-compatible API |
| [Usage and budget](17-usage-and-budget.md) | What it costs, and spending caps |
| [Security, backup and updates](18-security-backup-updates.md) | Passkeys, exporting and importing, moving from Hermes or OpenClaw, and updating |
| [Privacy and your data](20-privacy-and-your-data.md) | What's stored and where, which services see what, exporting and deleting everything |
| [Troubleshooting](19-troubleshooting.md) | What to do when something doesn't work |

## Words used in this guide

| Word | Meaning |
|---|---|
| **Main** | Your main chat. It's pinned at the top of the chat list and can't be deleted. Messaging apps and email all talk to you in Main. |
| **Channel** | A messaging app or email address you can reach Pilot through. |
| **Linking** | Telling Pilot which account on a messaging app is yours, so it answers you and nobody else. |
| **Pairing code** | A 6-digit code Pilot sends to anyone who messages it from an account that isn't linked. You type it into Settings to link that account. |
| **Model** | The AI that writes Pilot's answers, such as a Cloudflare Workers AI model, DeepSeek, Claude, GPT or Gemini. |
| **BYOK** | "Bring your own key": using your own API key from DeepSeek, Anthropic, OpenAI or Google. |
| **Workspace** | Pilot's files, shown on the Files page. |
| **Task** | Instructions Pilot carries out later, by itself, sending you the result. |
| **Reminder** | Fixed words sent to you at a set time. No AI is involved. |
| **Skill** | A small tool (instructions and sometimes code) that Pilot can use. Pilot writes and tests skills, and you approve them. |
| **Connector** | Another service plugged into Pilot through an MCP server address, such as GitHub or a calendar. |
| **MCP** | Model Context Protocol, the standard way to plug tools into AI assistants. |
| **Tainted turn** | A reply in which Pilot has read outside content (a web page, a file, an email). In a tainted turn Pilot can't change memory, schedule tasks, or delete files you didn't name. See [Tools and safety](11-tools-and-safety.md). |
