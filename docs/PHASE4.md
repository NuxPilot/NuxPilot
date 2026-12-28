# Phase 4: Schedules and missions

Goal (from [PLAN.md](PLAN.md) §7): "every weekday 8am send me a brief on X to Telegram" works end to end.

Order: schedules, reminders and missions first, then deep research (`ResearchWorkflow`).

## How it works

- **Two kinds.** A **reminder** delivers fixed words and never calls a model. A **task** is instructions Pilot carries out later, unattended, and the answer is delivered.
- **Creating them.** In any chat, the model has `schedule_task`, `list_tasks` and `cancel_task`. The owner can also use the **Tasks** page (sidebar, or the command palette), which has a form, pause and resume, run now, edit and delete, and each task's last result.
- **Schedules.** Recurring schedules use Think's scheduled-task phrases: `every N minutes` (15 or more), `every N hours`, `every day at HH:MM`, `every weekday at HH:MM`, and `every week on monday,thursday at HH:MM`. One-off times are a local date and time, or an ISO timestamp with an offset, up to a year ahead. `src/tasks/schedule.ts` checks and normalises them and works out the next run for display, including across daylight-saving changes.
- **Timezone.** The owner's timezone comes from their browser the first time the web app connects. They can change it on the Tasks page. Each task keeps the zone it was made with. Chats see the current local time to the minute: a `whenChanged: "remind"` context block adds a short note after the user message, so the cached prompt is not rewritten.
- **Arming.**
  - Recurring tasks are declared to Think from the hub's own table (`Hub.getScheduledTasks`). Think keeps one occurrence armed per task and is re-synced (`internal_reconcileScheduledTasks`) whenever a task changes.
  - One-off times, and **Run now**, use the Agents SDK's `schedule()`.
  - Each occurrence has a key, so one delivered twice runs once.
- **Running a task.**
  - Each task has its own **`Mission`**: a `Chat` subclass and a facet of the hub, named `task-<id>`. A daily briefing therefore keeps its own history and can say what changed since last time, without cluttering Main.
  - A Mission runs with nobody watching: it gets no tools that need the owner's approval and no scheduling tools, and is told never to buy, post or send things itself.
  - It doesn't appear in the chat list.
  - Usage and budget caps apply as in any chat.
- **Never block the scheduler.**
  - The schedule callback only submits the Mission's turn as a durable submission (`runTurn({ mode: "submit" })`) and returns.
  - When the answer is done, the Mission hands it to the hub (`onChatResponse` → `Hub.finishTask`), and the hub records and delivers it.
  - A result that arrives twice, or after the task was deleted, is ignored.
  - This came from local testing. With the model call inside the callback, wrangler warned that the job was "dispatching for over 30s", which holds up every other schedule on the hub.
- **Delivery.**
  - Results go out through `notifyOwner`: always into Main, plus the task's own choice (`auto`, `web`, `telegram`, `whatsapp`, `messenger`, `x` or `email`), with the usual fallbacks from Phase 3.
  - A failed run is reported in the web app only.
  - The delivery note travels with every run's message, because a Mission's system prompt is fixed at its first turn (Think keeps it stable for the prompt cache).

## Deep research

- **Starting a job.** In a chat, the model's `research` tool starts a job. On the Tasks page, use the **Research** button. Up to 3 jobs run at once.
- **Where it runs.** Each job gets a **`Researcher`**: an unattended `Chat` facet named `research-<id>`, with 25 steps per turn. It starts **`ResearchWorkflow`** (a `ThinkWorkflow`, binding `RESEARCH_WORKFLOW`). From a sub-agent, `runWorkflow` needs `agentBinding: "Pilot"`.
- **The workflow's steps.** Each model step is a durable `step.prompt()` turn in the Researcher's conversation, with a Zod output schema:
  1. **plan**: 2 to 6 sub-questions.
  2. **investigate**: one step per sub-question. It returns findings with source URLs and a confidence level.
  3. **report**: the title, a 2 to 4 sentence summary, and the body.
- **Saving.** A `save` step writes `/workspace/research/<date>-<slug>.md`: the title, the question, the date and source count, the summary, the body, and the distinct sources numbered. A `deliver` step then hands the result to the hub, which delivers the summary and the file path through `notifyOwner`. A deploy or eviction part-way through resumes at the step it reached.
- **Progress.** `reportProgress` shows the stage ("Investigating 2 of 4: …") on the Tasks page, which polls while a job runs.
- **Stop and remove.** **Stop** terminates the workflow and nothing is delivered. Removing a job keeps its report in Files.
- **Lost results.**
  - The first local run finished its workflow, but the result never reached the hub: `onWorkflowComplete` relaying to the hub failed with an opaque runtime "internal error", three times.
  - Delivery is now a durable `step.do("deliver")`, which is retried and shows its error on the instance.
  - As a safety net, listing jobs settles any job still "running" after 10 minutes by asking the workflow for its real status (`getWorkflowStatus`). That recovered the stuck run with its full result.

Verified locally with a real model and the local Workflows runtime. Two small questions each took about 1.5 minutes from plan to delivered, with 10 and 13 sources. The report files are well formed, and their claims matched the SDK's type definitions. `web_search` was unavailable (no AI Gateway credits), so the model used `web_fetch` on docs and source files.

## Done

| Part | Where |
|---|---|
| Schedule phrases, one-off times, timezones, next run | `src/tasks/schedule.ts` |
| Task storage in the hub (cap of 50 active), checks, views | `src/tasks/store.ts` |
| Hub: timezone, `getScheduledTasks`, create, update, pause, delete, run now, `runTask` / `finishTask` | `Hub` in `agents/hub.ts` |
| `Mission` (unattended `Chat`), durable start, hand-back | `agents/chat.ts` |
| Model tools `schedule_task`, `list_tasks`, `cancel_task`; local time in the context | `Chat.#taskTools`, `Chat.configureContext` |
| Tasks page: form (once, daily, weekdays, weekly on chosen days, every few hours or minutes), timezone picker, pause, run now, edit, delete, last result | `TasksPanel.client.vue`, `pages/tasks.vue`, `useHub` |
| Deep research: workflow, schemas, prompts, report rendering; Researcher facet; hub jobs (start, progress, finish once, stop, delete, settle stuck); `research` tool; Research section on the Tasks page; `/files?dir=` | `src/research/`, `Researcher` in `agents/chat.ts`, `Hub` research methods, `TasksPanel.client.vue`, `FileBrowser.client.vue` |
| Tests:<br>• unit: phrases and their errors, DST conversions, next runs, one-off times<br>• integration: input checks, arming and disarming (Think list and SDK schedules), pause and resume, a reminder delivered once and marked done, a mission answer delivered once and dropped after delete, cap, timezone from the browser only until set; research requests checked and capped, a report delivered once, nothing from a stopped job<br>• unit: report sources, rendering, file names, progress text | `test/schedule.test.ts`, `test/research.test.ts`, `test/integration/tasks.test.ts` |

Verified locally with a real model. In Main, one message ("remind me in 3 minutes to stretch, and every weekday at 8:00 give me a two-line summary of the top tech headline, sent to email") created both tasks in Europe/London time, taken from the browser. The reminder fired on the minute while the headline task was running, and was delivered to Main and by email (simulated). **Run now** on the headline task returned at once, then its answer arrived in Main and by email. A later run said nothing had changed since the previous one.

## Notes

- Think's schedule phrases have no monthly option yet. The model is told the phrases it may use.
- Tasks run with the same tools as chats. Web search needs AI Gateway credits (`web_search_payment_required` otherwise); the model then falls back to `web_fetch`.
- Pausing a recurring task takes it out of Think's list. Resuming re-arms it from now. A finished one-off stays listed as done, and can be given a new time.

## Remaining for Phase 4

Nothing required for the exit criterion. Later ideas: scheduled research (a task that starts a research job), and rendering summaries as Markdown on the Tasks page.
