# Security, backup and updates

## Your account

NuxPilot has exactly one account: yours. Sign-ups close once the owner account exists, and every page, chat and file checks that it's you.

### Passkeys

A passkey lets you sign in with your fingerprint, face or device PIN instead of a password. Open **Settings → Security** → **Add a passkey** and follow your device's prompts. Add one on each device you use. **Remove** deletes one.

### Password

**Settings → Security → Password** changes it. Your other devices are signed out; this one stays signed in, and your passkeys keep working.

### Signed-in devices

**Settings → Security → Signed-in devices** lists every browser signed in to your NuxPilot. **Sign out** ends one, and **Sign out all other devices** ends all but the one you're using. If you see one you don't know, sign it out and change your password.

### Sandbox self-test

**Settings → Security → Run sandbox self-test** checks that skill code is properly sealed: an allowed website gets a secret added, a blocked one is refused, and the code can't see the secret. Use it if you're curious, or if support asks.

### How your secrets are kept

- API keys, bot tokens, app secrets, connector sign-ins and push keys are encrypted with your own key (`CREDENTIALS_KEY_V1`) and are never shown again after you enter them.
- Access keys for other apps are stored only as a fingerprint (hash).
- Sign-in attempts, webhooks and API calls are rate limited.
- Pages can't be embedded in other websites, and can't load anything from them.

## Back up (export)

**Settings → Backup → Download export** downloads `assistant-export-<date>.zip`, containing:
- your settings: Pilot's name, timezone, tool rules, browser sites, spending limits, where notices go, voice replies, and which models you use
- memory, instructions and learned rules
- tasks, skills (with their files), projects, connector list, linked channel accounts
- chats (as data for import, and as readable Markdown)
- your workspace files

It **never** includes API keys, tool secrets, channel tokens, connector sign-ins or passwords. After importing somewhere else, you reconnect those.

With many chats this takes a little while: the page shows how many it has read. Keep it open until the file downloads. An export can hold up to 1.5 GB of files.

Export before updating, and every so often.

## Restore (import)

**Settings → Backup → Import a zip** takes an export back, here or on a new NuxPilot. It only **adds**, never deletes or overwrites:
- Settings are filled in where you haven't set them yet. Models that need a key are listed for you to set up again.
- Chats, files, skills, tasks and rules are added if they aren't already there. Existing chats get only the messages they're missing.
- A memory block that differs from yours is saved as a file in `imports/` for you to compare and merge by hand.
- One-off tasks whose time has passed come in paused.
- Importing the same zip twice adds nothing the second time. If an import is interrupted, import the same zip again to finish it.

The page shows a report of what came in and what to reconnect.

## Move from Hermes or OpenClaw

**Settings → Backup → Move from Hermes or OpenClaw**:

1. Press **Pick a folder** and choose:
   - **Hermes**: the `.hermes` folder in your home folder.
   - **OpenClaw**: `.openclaw/workspace` in your home folder.
   These folders are hidden. On a Mac press **Cmd+Shift+.** in the folder picker to show them. On Windows they're under `C:\Users\<you>`.
2. NuxPilot reads only memory, persona, skill and schedule files. Secrets (`.env`, `auth.json` and so on) never leave your computer.
3. Tick what to bring across:
   - **What it knew about you**: added to "About you", skipping anything already there.
   - **Its own working notes**: added to Pilot's notes.
   - **Its personality (SOUL.md)**: added to your instructions. Off by default.
   - **Its name**: renames Pilot.
   - **Skills**: arrive as proposals on the Skills page, for you to review and approve.
   - **Scheduled jobs** (Hermes only): arrive **paused**, so nothing runs until you turn it on in Tasks.
   - **Copies of the original files**: saved in Files under `imported/`, where they can be searched.
4. Press **Import**.

OpenClaw keeps its scheduled jobs in a database, not in files, so they can't come across. List them with `openclaw cron list` and set them up again in Tasks.

## Updating

The **Version** card on the Backup page (and the user menu) shows the version you're running. When a newer version is out, the sidebar shows **Update available**. The check sends only your version number; see [Privacy and your data](20-privacy-and-your-data.md#the-update-check).

To update:
1. **Download an export** first.
2. In your NuxPilot folder, run `pnpm nuxpilot update`.

This gets the latest release, builds it, updates the database, then deploys the engine and the web app. If the build fails, the version you're running stays as it is. You can skip versions: it catches up in one go.

[What changed in each version](../../CHANGELOG.md)

To try the newest code before it's released, add `--unreleased`.

If you changed the code yourself, run `pnpm nuxpilot deploy` to put your changes live.

Open browser tabs reconnect by themselves. Your data stays where it is.
