import { describe, expect, it } from "vitest";
import {
  cleanPath,
  cronToRepeat,
  detectSource,
  identityName,
  intervalToRepeat,
  meaningful,
  newEntries,
  parseHermesJobs,
  planForeignImport,
  splitEntries,
  wanted,
} from "../src/portability/foreign";

const SKILL = "---\nname: daily-brief\ndescription: Writes a short morning brief from the news.\n---\n\nRead three sources and summarise.";

describe("which files are read", () => {
  it("takes memory, persona, skills and jobs, never secrets or sessions", () => {
    for (const p of ["memories/USER.md", "SOUL.md", "cron/jobs.json", "skills/research/arxiv/SKILL.md", "skills/research/arxiv/references/api.md", "memory/2026-12-01.md", "IDENTITY.md"]) {
      expect(wanted(p)).toBe(true);
    }
    for (const p of [".env", "auth.json", "config.yaml", "state.db", "sessions/abc.json", "credentials/openai.json", "openclaw.json", "skills/.hub/lock.json", "profiles/work/memories/USER.md", "cron/output/x.md"]) {
      expect(wanted(p)).toBe(false);
    }
  });

  it("cleans paths and tells the two apart", () => {
    expect(cleanPath("workspace\\SOUL.md")).toBe("SOUL.md");
    expect(cleanPath("../etc/passwd")).toBeNull();
    expect(detectSource(["memories/MEMORY.md"])).toBe("hermes");
    expect(detectSource(["AGENTS.md", "SOUL.md"])).toBe("openclaw");
    expect(detectSource(["notes.txt"])).toBeNull();
  });
});

describe("reading the files", () => {
  it("splits Hermes memory on §, and drops template text from OpenClaw files", () => {
    expect(splitEntries("Lives in Leeds\n§\nHas a cat called Miso\nwho is 4\n§\n")).toEqual(["Lives in Leeds", "Has a cat called Miso\nwho is 4"]);
    expect(meaningful("# USER.md\n\n- **Name:**\n- _(What do they call you?)_\n<!-- fill in -->")).toBe("");
    expect(meaningful("# USER.md\n\n- **Name:** Sam\n- Prefers short answers")).toBe("# USER.md\n\n- **Name:** Sam\n- Prefers short answers");
    expect(identityName("# IDENTITY\n- **Name:** Molty\n- Emoji: 🦞")).toBe("Molty");
    expect(identityName("- Name: _(pick something)_")).toBeNull();
  });

  it("turns cron schedules into NuxPilot repeats where they match", () => {
    expect(cronToRepeat("0 9 * * *")).toBe("every day at 09:00");
    expect(cronToRepeat("30 7 * * 1-5")).toBe("every weekday at 07:30");
    expect(cronToRepeat("0 18 * * mon,thu")).toBe("every week on monday,thursday at 18:00");
    expect(cronToRepeat("*/30 * * * *")).toBe("every 30 minutes");
    expect(cronToRepeat("*/5 * * * *")).toBeNull();
    expect(cronToRepeat("0 */2 * * *")).toBe("every 2 hours");
    expect(cronToRepeat("0 9 1 * *")).toBeNull();
    expect(intervalToRepeat("every 2h")).toBe("every 2 hours");
    expect(intervalToRepeat("every 45m")).toBe("every 45 minutes");
    expect(intervalToRepeat("every 5m")).toBeNull();
  });

  it("reads Hermes jobs, with a reason for the ones that can't come across", () => {
    const now = Date.parse("2026-12-25T00:00:00Z");
    const jobs = parseHermesJobs(
      JSON.stringify({
        jobs: [
          { id: "a", name: "Daily briefing", prompt: "Summarise AI news", schedule: { kind: "cron", expr: "0 9 * * *", display: "0 9 * * *" }, skills: ["ai-news"], enabled: true },
          { id: "b", name: "Monthly", prompt: "Pay rent", schedule: { kind: "cron", expr: "0 9 1 * *" } },
          { id: "c", name: "Later", prompt: "Call mum", schedule: { kind: "once", run_at: "2027-01-05T10:00:00Z" } },
          { id: "d", name: "Gone", prompt: "Old", schedule: { kind: "once", run_at: "2026-01-01T10:00:00Z" } },
          { id: "e", name: "Done", prompt: "x", state: "completed", schedule: { kind: "cron", expr: "0 9 * * *" } },
          { id: "f", prompt: "Check the feed", schedule: { kind: "interval", display: "every 2h" } },
        ],
      }),
      now,
    );
    expect(jobs.map((j) => [j.title, j.repeat ?? j.at, Boolean(j.problem)])).toEqual([
      ["Daily briefing", "every day at 09:00", false],
      ["Monthly", null, true],
      ["Later", "2027-01-05T10:00:00.000Z", false],
      ["Gone", null, true],
      ["Check the feed", "every 2 hours", false],
    ]);
    expect(jobs[0]!.body).toMatch(/used the skill ai-news/);
    // A bare list works too, and nonsense gives nothing.
    expect(parseHermesJobs(JSON.stringify([{ prompt: "p", schedule: { kind: "cron", expr: "0 8 * * *" } }]), now)).toHaveLength(1);
    expect(parseHermesJobs("not json", now)).toEqual([]);
  });

  it("adds only entries that aren't there yet", () => {
    expect(newEntries("- Lives in Leeds", ["lives in  leeds", "Has a cat", "Has a cat"])).toEqual(["- Has a cat"]);
  });
});

describe("the plan", () => {
  it("for Hermes: memory, notes, persona, skills with references (no scripts), jobs and copies", () => {
    const plan = planForeignImport([
      { path: "memories/USER.md", text: "Lives in Leeds\n§\nPrefers short answers" },
      { path: "memories/MEMORY.md", text: "The NAS is at 192.168.1.5" },
      { path: "SOUL.md", text: "You are calm and kind." },
      { path: ".env", text: "OPENAI_API_KEY=sk-secret" },
      { path: "skills/news/daily-brief/SKILL.md", text: SKILL },
      { path: "skills/news/daily-brief/references/sources.md", text: "BBC, Reuters" },
      { path: "skills/news/daily-brief/scripts/fetch.py", text: "print(1)" },
      { path: "cron/jobs.json", text: JSON.stringify([{ name: "Brief", prompt: "Brief me", schedule: { kind: "cron", expr: "0 8 * * *" } }]) },
    ]);
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.source).toBe("hermes");
    expect(plan.aboutYou).toEqual(["Lives in Leeds", "Prefers short answers"]);
    expect(plan.notes).toEqual(["The NAS is at 192.168.1.5"]);
    expect(plan.persona).toBe("You are calm and kind.");
    expect(plan.skills).toHaveLength(1);
    expect(plan.skills[0]!.references).toEqual([{ path: "references/sources.md", content: "BBC, Reuters" }]);
    expect(plan.skills[0]!.skipped).toEqual(["scripts/fetch.py"]);
    expect(plan.tasks[0]!.repeat).toBe("every day at 08:00");
    expect(plan.files.map((f) => f.path)).toEqual(["imported/hermes/memories/USER.md", "imported/hermes/memories/MEMORY.md", "imported/hermes/SOUL.md"]);
    expect(JSON.stringify(plan)).not.toContain("sk-secret");
  });

  it("for OpenClaw: USER and MEMORY as facts, the name, daily logs as files, and a note about jobs", () => {
    const plan = planForeignImport([
      { path: "workspace/USER.md", text: "# USER\n- Name: Sam\n- Works nights" },
      { path: "workspace/MEMORY.md", text: "Decided to move to Leeds in March." },
      { path: "workspace/IDENTITY.md", text: "- Name: Molty" },
      { path: "workspace/AGENTS.md", text: "Be careful with email." },
      { path: "workspace/memory/2026-12-01.md", text: "Talked about the move." },
    ]);
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.source).toBe("openclaw");
    expect(plan.aboutYou).toEqual(["# USER\n- Name: Sam\n- Works nights", "Decided to move to Leeds in March."]);
    expect(plan.name).toBe("Molty");
    expect(plan.files.map((f) => f.path)).toContain("imported/openclaw/memory/2026-12-01.md");
    expect(plan.remarks.join(" ")).toMatch(/openclaw cron list/);
  });

  it("says so when the folder is neither", () => {
    expect(planForeignImport([{ path: "notes.txt", text: "x" }])).toEqual({ error: expect.stringMatching(/doesn't look like a Hermes or OpenClaw folder/) });
  });
});
