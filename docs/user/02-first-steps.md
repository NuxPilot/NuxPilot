# First steps

## Create your owner account

1. Open your NuxPilot address in a browser. A new install sends you to the **Setup** page.
2. Fill in **Your name**, **Email** and a **Password** of 12 characters or more.
3. Fill in **Setup token**: setup showed it at the end of the install. It's also in `.nuxpilot/secrets.json` as `SETUP_TOKEN` (for a copy made with `--name pilot-test`, in `.nuxpilot/pilot-test/secrets.json`). In Docker, it's in the log.
4. Press **Create owner account**.

The first account becomes the **owner**, and sign-ups close for good. Nobody else can create an account, even with the setup page address.

You land on **Settings → Getting started**.

## Sign in later

Open your NuxPilot address. Sign in with your email and password, or with a **passkey** once you've added one (Settings → Security). If you open a page while signed out, you go back to that page after signing in.

## Find your way around

### The sidebar (left)

- **Pilot's name and logo** at the top.
- **New chat**, then your **chats**. **Main** is pinned first. Chats inside projects are grouped under the project's name. Archived chats are at the bottom under **Archived**.
- **Tasks**: reminders, scheduled jobs and research.
- **Skills**: tools Pilot has written for you.
- **Learned**: what Pilot learned from your feedback, and memory history.
- **Files**: Pilot's workspace.
- **Settings**: its sections are listed in a menu beside the page. On a phone or narrow window, pick the section from the drop-down at the top.
- **Your name** at the bottom opens the user menu: Settings, Appearance (light, dark or system; also under Settings → Appearance), the NuxPilot version, and Sign out.

You can collapse the sidebar, or drag its edge to resize it. On a phone it opens from the menu button.

If the sidebar shows **Update available**, a newer version of NuxPilot has been released. See [updates](18-security-backup-updates.md#updating).

### Search (Ctrl+K or ⌘K)

Press **Ctrl+K** (Windows) or **⌘K** (Mac), or click **Search…** in the sidebar. You can:
- start a new chat
- jump to a chat by name
- find words **in messages** across all your chats (matches by meaning are included and marked)
- find files
- jump to any Settings page, Tasks, Skills or Learned

### Settings pages

| Page | What it's for |
|---|---|
| Getting started | A checklist of what's set up and what's left |
| Model | Which AI model Pilot uses for each job |
| Usage | What Pilot has cost, and spending caps |
| Personalise | Pilot's name, your standing instructions, and memory |
| Appearance | Light or dark |
| Tools | What Pilot may do on its own |
| Web search | The three levels of web search, and which one is in use |
| Connectors | Other services plugged into Pilot |
| Channels | Messaging apps and email |
| App | Installing NuxPilot, and notifications |
| API & MCP | Access keys for other apps |
| Shared links | Public links you've made to chats |
| Browser | Pilot's web browser and Live View |
| Security | Passkeys, and a sandbox self-test |
| Backup | Export, import, moving from another assistant, and the version |

## The Getting started checklist

**Settings → Getting started** shows what's done and what's left, each with a button that takes you to the right place. Until the first steps are done, a small reminder also shows in the sidebar.

| Step | Why |
|---|---|
| **Choose a model** | Pilot already works on a free Cloudflare model. A stronger model (DeepSeek, Claude, GPT, Gemini) gives much better answers and tool use. See [Models](04-models.md). |
| **Add a passkey** | Sign in with your fingerprint, face or device PIN instead of a password. |
| **Set a spending cap** | A daily or monthly dollar limit, so a runaway job can't run up a surprise bill. See [Usage and budget](17-usage-and-budget.md). |
| **Check your timezone** | Reminders and scheduled tasks run on this clock. It's taken from your browser the first time you connect. You can change it on the Tasks page. |
| **Link a messaging app** | Talk to Pilot from Telegram and other apps, and get reminders there. See [Channels](06-channels.md). |
| **Web search** (optional) | Shows the three levels of web search, what each costs and which one is in use. Basic works from the start. See [Web search](21-web-search.md). |
| **Give Pilot an email address** (optional) | Email Pilot and get replies in the same thread. Needs a domain on Cloudflare. |
| **Tell it about yourself** (optional) | Standing instructions Pilot follows everywhere. See [Personalise](05-personalise-and-memory.md). |

None of these are required. You can chat straight away.
