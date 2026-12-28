# Tasks, reminders and research

Open **Tasks** in the sidebar.

## Reminders and tasks

- A **reminder** sends you fixed words at a set time ("Call Sam"). No AI is used.
- A **task** is instructions Pilot carries out later, by itself, sending you the result ("Every weekday at 8, brief me on AI news").

### Create one by asking

In any chat, just ask:
- "Remind me at 5pm to call Sam."
- "Every weekday at 8:00, give me a two-line summary of the top tech headline, and send it to Telegram."
- "Every Monday and Thursday at 18:00, check the weather for Saturday and tell me if it's good for a walk."

Pilot creates it and tells you when it will first run. You can also ask "what tasks do I have?" or "cancel the weather one".

### Create one on the Tasks page

Press **New**, then fill in:
- **Title**.
- Reminder or task. For a task, **What should Pilot do?** Write it so it makes sense on its own later: Pilot can search the web, read files and use its browser, but there's nobody to ask while it works.
- **When**: **Once** (a date and time), **Every day**, **Every weekday**, **Every week on…** (pick the days), **Every few hours**, or **Every few minutes** (15 or more).
- **At**: the time of day.
- **Also send to**: where to send the result besides Main. Automatic uses the app you messaged from most recently.

Press **Schedule**.

### Manage tasks

Each task's menu has **Pause** and resume, **Run now**, **Edit** and **Delete**. Each task shows when it runs next, and its last result (**Sent**, **Running** or **Failed**).

- Pausing takes a repeating task off the schedule; resuming starts it again from now.
- A one-off task that has run stays listed as done. Edit it to give it a new time.
- Each task keeps its own history, so a daily briefing can tell you what changed since yesterday. It doesn't clutter your chat list.
- You can have up to 50 active tasks.

### Your timezone

Tasks run on **Your timezone**, shown on the Tasks page. It's taken from your browser the first time you use NuxPilot. Change it there if it's wrong. Each task keeps the timezone it was made with.

### Limits

- There's no monthly schedule yet ("on the 1st of every month").
- Tasks run unattended, so they can't use tools that need your approval, and they never buy, post or send things on your behalf.
- Task runs count towards your spending caps.

## Deep research

Research searches the web many times, so the [level of web search](21-web-search.md) you have makes a big difference to the report.

Research is a longer job: Pilot plans 2 to 6 sub-questions, investigates each one with web search and web pages, and writes a report with numbered sources. It takes a few minutes and runs in the background.

### Start research

- **In a chat**: "Research what a heat pump would cost to run in the UK compared with a gas boiler." Pilot may answer a smaller question straight away. If web search isn't working, it offers a research job instead: say yes to start it.
- **On the Tasks page**: the **Research** section → **Research**. Enter the **Question** (include the scope, timeframe or angle you care about), optionally a **Project**, and where to **Also send the summary**. Press **Start research**.

Up to 3 research jobs run at once.

### While it runs

The Research section shows progress, such as "Investigating 2 of 4: …". Press **Stop** to end it; nothing is delivered and what it found so far is discarded. If a job shows **Failed**, the card says why; **Try again** asks the same question again.

### When it finishes

- The report is saved in Files under `research/<date>-<title>.md` (or in the project's folder if you started it in a project).
- A summary and the file's location are sent to Main and to your messaging app. If you asked in another chat, they also appear in that chat.
- **Open report** (on the job, and under the summary) opens it as a page to read or print.
- The job shows **Done**. **Remove from list** hides it; the report stays in Files.
- New research reads earlier reports on the same subject first, and focuses on what's new or changed.

You can download a report as PDF, Word, Markdown or HTML. See [Sharing and exporting](14-sharing-and-export.md).
