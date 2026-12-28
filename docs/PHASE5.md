# Phase 5: Skill Forge

Goal (from [PLAN.md](PLAN.md) §7): the agent writes a skill, tests it, the owner approves it, and it is used in later turns.

## How it works

- **Format.** Skills are Agent Skills: a `SKILL.md` (name, description, instructions), optional `scripts/*.js` and optional `references/*` (md, txt, json, csv). Permissions travel in the frontmatter `metadata` (`allowed-hosts`, `secrets`), so the file describes itself.
- **Writing one.** In a web chat, the model has `propose_skill`. Its input is the whole draft:
  - name, description, instructions, scripts and references
  - the exact hostnames scripts may fetch, and the names of secrets they need
  - fixtures: an input, plus either the expected output (objects match as a subset) or `expectError`
  - a one-line note for the owner
  - Every script needs at least one fixture.
  - Proposing an existing name proposes that skill's next version.
  - The tool is not offered to Missions or research, and refuses on messenger turns ("only available in the web app").
- **Checks before anything runs** (`src/skills/forge.ts`):
  - **Name:** spec-valid.
  - **Description:** 20 to 1024 characters.
  - **Scripts:** at most 10, 100 KB each, and each must `export default` a function.
  - **References:** 200 KB in total.
  - **Hosts:** exact public hostnames, at most 10, and only when there are scripts.
  - **Secrets:** at most 5 UPPER_SNAKE names, and only with hosts.
  - **Fixtures:** at most 20.
  - **SKILL.md:** the rendered file must parse with `parseSkill` with no warnings.
- **Testing.**
  - The hub runs every fixture, four at a time, each in a fresh Dynamic Worker (`LOADER.load`) with a 30 s limit.
  - The script gets the draft's own network policy:
    - no hosts means no network at all (`globalOutbound: null`)
    - otherwise every request goes through `SkillHttpGateway`, which refuses other hosts with a 403, caps requests at 1 MB and responses at 5 MB, and adds the owner's secrets (below)
  - Scripts are function-style (`export default async function run(input, ctx)`). `ctx.files` holds the references; `ctx.log()` records up to 50 lines.
  - The report goes back to the model, which fixes failures and proposes again.
- **Review.**
  - The **Skills** page lists skills with their status, hosts and missing secrets, and any version waiting for review.
  - Review shows the note, the permissions (anything new compared with the current version is highlighted), each fixture's input, output or error, and every file as a line diff against the current version.
  - **Approve** is refused while any fixture fails. If the version adds hosts or secrets, the owner confirms them first.
  - **Reject** and **Run tests again** (for example, after adding a secret) are also available.
  - A newer proposal replaces an older pending one.
- **Versions.** Versions are never changed once stored. Approving points the skill at a version. Any earlier approved version can be made current again (rollback). A skill can be switched off, or deleted with all its versions.
- **Using skills.**
  - Each chat's `getSkills()` returns one source that asks the hub for active skills on every `list()`, and Think lists sources again on every turn. A newly approved skill is therefore in the catalog from the next message, in every chat, Mission and channel.
  - Think's `activate_skill` and `read_skill_resource` work as usual.
  - `run_skill_script` goes to `Hub.runForgeScript`, which takes the code and permissions from the **approved version in the hub, not from the caller**. It runs them in a cached Dynamic Worker (`LOADER.get`), keyed by skill, code hash and policy hash, so a new version or permission change gets a new isolate.
- **Secrets for skills.**
  - Stored like model keys, in D1 `credentials` with kind `tool`, encrypted by the engine. They are managed in the "Secrets for skills" section of the Skills page through `/api/skills/secrets`.
  - Each has a name (as the skill names it), a header and prefix (default `Authorization`), and the hosts it may be sent to.
  - The gateway adds it only when the skill lists that secret name **and** the owner listed that host on the secret. Scripts never see the value.
  - Values are write-only: the page shows the last four characters.
- **Importing.**
  - **Import SKILL.md** takes a pasted Agent Skills file and keeps only its name, description and instructions. It is approved at once, because the owner chose it.
  - Scripts from elsewhere are not imported. Pilot can add tested scripts as a new version.

## Done

| Part | Where |
|---|---|
| Draft checks, SKILL.md rendering, fixture matching, line diff, permission change, SKILL.md import | `src/skills/forge.ts` |
| Script harness and runner (draft and active modes, timeout, logs), cache keys | `src/skills/runner.ts` |
| Gateway: host allowlist, size caps, tool secrets from D1 | `src/skills/gateway.ts` |
| Skill and version storage in the hub, summaries, detail with diff | `src/skills/store.ts` |
| Hub: propose (with tests), import, list, detail, retest, approve, reject, rollback, enable, delete, `activeSkillEntries`, `runForgeScript` | `Hub` in `agents/hub.ts` |
| Chat: live skills source, script runner, `propose_skill` | `Chat.getSkills`, `Chat.getSkillScriptRunner`, `Chat.#forgeTools` |
| Skills page: list, review, versions and rollback, import, secrets; nav and palette entries | `SkillsPanel.client.vue`, `pages/skills.vue`, `useHub`, `server/api/skills/secrets/` |
| Tests:<br>• unit: draft checks and their errors, SKILL.md round trip and quoting, matching, judging, diff, permission change<br>• integration (real Dynamic Workers): failing proposal can't be approved, newer proposal supersedes, approve, catalog entries, running a script with files and logs, errors; diff against current, rollback, switch off; no-host script has no network, other hosts get 403; bad drafts refused, import, delete | `test/forge.test.ts`, `test/integration/forge.test.ts` |

Verified locally with a real model:
1. In a new chat: "write a skill called currency-convert … using the Frankfurter API".
2. Pilot probed the API with `web_fetch` and found two quirks (a same-currency pair returns 422, an unknown code returns 404). It handled both, and proposed a skill with six fixtures.
3. The four fixtures that call the API went through the gateway to the live service and passed. So did the two that check bad input. For the live-rate cases it asserted only the stable fields.
4. The review page showed the new host, the results and the files. Approving asked to confirm `api.frankfurter.dev`.
5. In another new chat, "How much is 750 GBP in Japanese yen right now?" made Pilot call `activate_skill` and then `run_skill_script` on its own, and answer from the result.

## Notes

- A secret only ever goes to hosts the owner listed on it. But a host that echoes request headers back would show the secret to the script. Only list hosts that are the service itself.
- Draft tests can reach the hosts the draft asks for before the owner has approved anything. That is no more than `web_fetch` already allows, and secrets still need the owner's host list.
- Imported skills are instructions only. Their text reaches the model like any skill, so import only what you would paste into a chat.
- Gateway secret injection is covered by code review and the host checks in tests. A call with a real key has not been run yet: add a key for a service you use and ask Pilot for a skill that needs it.

## Remaining for Phase 5

Nothing required for the exit criterion. Later ideas:
- Owner edits to a skill in the page (for now, ask Pilot).
- Importing scripts from external skills, with fixtures.
- Storage capabilities for scripts (KV-style scratch space, workspace read).
