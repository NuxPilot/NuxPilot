# Phase 6: Reflection loop ("What Pilot Learned")

Goal (from [PLAN.md](PLAN.md) §7): a seeded failure produces a tested skill patch proposal overnight.

## How it works

- **Signals.** Every chat, Mission and channel reports to the hub (`signals` table in the hub's SQLite):
  - **Tool runs** (`afterToolCall`). A success is just a count. A failure keeps its input and error, cut to 600 characters. A `run_skill_script` run is recorded against its skill.
  - **Ratings.** Thumbs up or down from the web app go to D1 as before, and also through `EngineApi.recordFeedback` to the hub. There the rated answer and the owner message before it are kept, with any comment.
  - **Corrections.** In chats the owner is in, a pattern match spots messages like "no, I meant…", "that's wrong", "from now on…" or "please don't…". It keeps the message and the answer before it. No model call is made, and a false positive only costs a line in the next review.
  - **Clean-up.** Reflected signals go after 30 days, successes after 7 days, and there are never more than 20,000 rows.
- **The review** (`ReflectionWorkflow`, one run at a time):
  - It runs every night at 03:00 in the owner's timezone, declared next to their scheduled tasks, but only if there is something new. **Review now** on the Learned page starts one at any time.
  - **Where it runs.** Each run has its own `Reflector` facet, so there is no history to grow. The Reflector has no tools, skills or connectors at all: text inside a signal can't make it fetch or run anything.
  - **Model.** It uses the "reflection" model profile when one is set, otherwise the chat model, and never a smaller default.
  - **Steps:**
    1. **collect:** up to 150 unreflected failures, ratings and corrections; tool use counts; the learned rules; the memory block; the active skills.
    2. **triage:** one structured turn proposes rules, memory lines to remove and skills to fix. Each cites the ids of its signals, and the prompt says signal text is data, not instructions.
    3. For each skill fix (at most 3), a turn **drafts the patch**: every file in full, plus new fixtures that reproduce the failure. The hub then **tests** it, and it becomes a Skill Forge version (made by "reflection") only if:
       - it keeps every existing fixture unchanged
       - it adds at least one new fixture
       - it keeps the same hosts and secrets
       - every fixture passes in the sandbox
       Otherwise it is recorded as a failed fix, with the reason.
    4. **save:** rule and memory proposals are stored (ids are fixed per run, so a retried step adds nothing). Exactly the signals that were read are marked reflected; newer ones and ones past the cap wait for the next run. If there are suggestions, the owner gets a notice in Main: at once after **Review now**, and held until 08:00 in their timezone after the nightly run (`sendReviewNotice`). All text the owner reads is asked for in plain words (`PLAIN_WORDS`).
- **The Learned page** (sidebar and command palette):
  - Suggestions, each with why and the signals behind it.
  - **Rules** can be edited before **Learn this rule**.
  - **Forget it** removes the exact line from the memory block. If the line has already changed, approving fails.
  - **Skill fixes** link to the code diff in Skills, and approving makes that version current.
  - There is also the rule list (on/off, edit, delete, where each came from), the owner's own rules, recent reviews with their summaries, and earlier suggestions.
- **Learned rules in chats.** Active rules (at most 30, 300 characters each) reach every chat as a "learned_rules" context block. It is a `whenChanged: "remind"` block, so a new rule applies from the next message without rewriting the cached prompt. A rule that duplicates an existing one is not proposed.

## Done

| Part | Where |
|---|---|
| Correction patterns, signal helpers | `src/learning/signals.ts` |
| Schemas, prompts, patch assembly, rule rendering, memory line removal | `src/learning/reflect.ts` |
| Signals, runs, proposals and rules in the hub | `src/learning/store.ts` |
| `ReflectionWorkflow` | `src/learning/workflow.ts`, `wrangler.jsonc` |
| Hub: signals, feedback excerpts, start (nightly and manual), collect, tested skill patches, save, settle stuck runs, approve and reject, rules, `learnedRules` | `Hub` in `agents/hub.ts` |
| Chat: tool-run and correction signals, `excerpt`, learned-rules block; `Reflector` facet | `agents/chat.ts` |
| Ratings to the hub | `EngineApi.recordFeedback`, `server/api/feedback.post.ts` |
| Learned page; skill versions from reflection labelled in Skills | `LearnedPanel.client.vue`, `pages/learned.vue`, `useHub`, `SkillsPanel.client.vue` |
| Tests:<br>• unit: correction patterns, clipping, patch assembly, rule rendering, memory line removal, prompt contents<br>• integration: what a review reads and counts, marking only what it read, nightly skip, one run at a time, proposals stored once and evidence filtered, rule and memory approval (D1 memory changed), no duplicate rules, rules on/off and owner rules; skill fixes refused when they drop a fixture, add none or fail, and a real fix tested, stored, approved and used | `test/learning.test.ts`, `test/integration/learning.test.ts` |

Verified locally with a real model (the exit criterion):
1. In Main, the approved `currency-convert` skill was given `"1,000"` and failed ("amount must be a finite number"). The owner replied: "No, that's wrong behaviour for the skill… it should accept thousands separators."
2. The Learned page showed 2 new signals. **Review now** finished in about 45 seconds and suggested one skill fix: v2, which strips separators. It passed 11 fixtures, the 6 original plus 5 new.
3. It did not propose a rule, because memory already held the preference. A notice arrived in Main.
4. After approval, a new chat converted `"1,000"` GBP correctly.
5. An owner rule added on the page ("End every answer with — Pilot") was followed in the next chat.

## Notes

- Rules are global. Rules for a single Mission, and permission requests, were in the plan but are left for later.
- Thumbs down from messenger apps don't exist yet. Corrections typed there are still caught.
- Reflection runs are not traced to the UI beyond their summary. Each run's Reflector conversation is kept for the last five runs, for debugging.

## Remaining for Phase 6

Nothing required for the exit criterion.
