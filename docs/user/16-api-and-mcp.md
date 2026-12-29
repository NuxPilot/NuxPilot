# Use NuxPilot from other apps

Other apps can talk to Pilot, search your chats and files, and save things, in two ways:
- **MCP**, for Claude, ChatGPT, Claude Code, Cursor, VS Code and other AI apps. Pilot appears as a connector or MCP server in them.
- **An OpenAI-compatible API**, for apps and scripts that work with OpenAI.

Open **Settings → API & MCP**. It shows your **MCP server address** (`https://<your NuxPilot>/mcp`) and **API base URL** (`https://<your NuxPilot>/v1`), each with a copy button.

## Make a key

A key works like a password for one app. Make one per app, so you can remove one without breaking the others.

1. Under **Make a key**, enter a **Name** (for example "Cursor on my laptop").
2. Tick **What it can do**:
   - **Chat**: talk to Pilot (the API, and the `ask` tool in MCP).
   - **Read**: search and read past chats, files, memory and tasks.
   - **Write**: save facts to memory, write files and schedule reminders. Scheduling tasks needs **Chat** as well, because a task runs later with Pilot's tools.
3. Under **Works for**, choose how long the key lasts: **30 days**, **90 days**, **1 year** (the default) or **Until I remove it**.
4. Press **Make key**, then **Copy**. **The key is shown only once.** The set-up examples on the page now have it filled in.

**Your keys** lists every key with its last 4 characters and when it was last used and when it ends, including keys apps got by signing in (those last until you remove them). **Remove** cuts that app off at once.

## Set-up examples

The page has ready-to-copy set-ups:
- **Claude Code**: a `claude mcp add` command.
- **Cursor, VS Code and other apps with an MCP settings file**: a JSON snippet.
- **Claude (claude.ai and the desktop app) and ChatGPT**: add a custom connector with the MCP address. No key needed: you're sent to NuxPilot to sign in, and a **Connect an app** page asks you to **Allow** or **Don't allow** it, showing what it will be able to do.
- **OpenAI-compatible API (curl)**: an example request. Use the model name `pilot`.

## What other apps can do through MCP

| Tool | Needs scope |
|---|---|
| `ask`: ask Pilot something and get its answer | Chat |
| `search_chats`, `read_chat`, `search_files`, `list_files`, `read_file`, `read_memory`, `list_tasks` | Read |
| `remember`, `write_file`, `schedule` (reminders) | Write |
| `schedule` (tasks) | Write and Chat |

Tools follow your [tool rules](11-tools-and-safety.md#tool-rules): a tool you set to Ask me first or Off isn't offered to other apps.

Answers through the API come from a separate, unattended Pilot that can read memory but not change it, and has no browser.
