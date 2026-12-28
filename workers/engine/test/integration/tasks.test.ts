import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";

// Scheduled reminders and tasks on the hub: checking input, arming, running an occurrence once,
// and the owner's timezone. Task runs that need a model are not covered here.
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => fn(hub));

const soon = () => new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

describe("timezone", () => {
  it("takes the browser's zone only until one is set", async () => {
    await inHub("tasks-tz", async (hub) => {
      expect(await hub.ownerTimezone()).toBe("UTC");
      expect(await hub.setTimezone("Europe/London", true)).toBe("Europe/London");
      expect(await hub.setTimezone("Asia/Tokyo", true)).toBe("Europe/London");
      expect(await hub.setTimezone("Asia/Tokyo")).toBe("Asia/Tokyo");
      await expect(hub.setTimezone("Nowhere/Land")).rejects.toThrow(/isn't a timezone/);
      expect(hub.getDefaultTimezone()).toBe("Asia/Tokyo");
    });
  });
});

describe("tasks", () => {
  it("checks what it is given", async () => {
    await inHub("tasks-a", async (hub) => {
      const base = { title: "Brief", kind: "task" as const, body: "Brief me" };
      await expect(hub.createTask({ ...base })).rejects.toThrow(/either a repeat schedule or a one-off time/);
      await expect(hub.createTask({ ...base, repeat: "every day at 8:00", at: soon() })).rejects.toThrow(/not both/);
      await expect(hub.createTask({ ...base, repeat: "every 5 minutes" })).rejects.toThrow(/15 minutes/);
      await expect(hub.createTask({ ...base, at: "2020-01-01T00:00Z" })).rejects.toThrow(/already passed/);
      await expect(hub.createTask({ ...base, repeat: "every day at 08:00", deliverTo: "fax" })).rejects.toThrow(/Deliver to/);
      await expect(hub.createTask({ ...base, repeat: "every day at 08:00", timezone: "Mars/Base" })).rejects.toThrow(/isn't a timezone/);
      await expect(hub.createTask({ ...base, body: " ", repeat: "every day at 08:00" })).rejects.toThrow(/What should your assistant do/);
      expect(await hub.listTasks()).toEqual([]);
    });
  });

  it("arms recurring tasks with Think and one-offs with a schedule, and disarms them", async () => {
    await inHub("tasks-b", async (hub) => {
      await hub.setTimezone("Europe/London");
      const daily = await hub.createTask({ title: "Morning brief", kind: "task", body: "AI news", repeat: "Every weekday at 8:00" });
      expect(daily).toMatchObject({ repeat: "every weekday at 08:00", timezone: "Europe/London", enabled: true, deliverTo: "auto" });
      expect(daily.nextRunText).toMatch(/, 08:00$/);
      // The nightly review ("reflection") is always declared alongside owner tasks.
      expect(Object.keys(hub.getScheduledTasks())).toEqual(["reflection", `task_${daily.id}`]);

      const once = await hub.createTask({ title: "Call Sam", kind: "reminder", body: "Call Sam", at: soon(), deliverTo: "telegram" });
      expect(once.nextRunAt).toBe(once.at);
      const armed = () => hub.getSchedules().filter((s) => s.callback === "runTaskCallback");
      expect(armed()).toHaveLength(1);

      // Pausing a recurring task takes it out of Think's list; resuming puts it back.
      await hub.setTaskEnabled(daily.id, false);
      expect(Object.keys(hub.getScheduledTasks())).toEqual(["reflection"]);
      expect((await hub.listTasks()).find((t) => t.id === daily.id)?.nextRunAt).toBeNull();
      await hub.setTaskEnabled(daily.id, true);
      expect(Object.keys(hub.getScheduledTasks())).toHaveLength(2);

      // Pausing a one-off cancels its schedule.
      await hub.setTaskEnabled(once.id, false);
      expect(armed()).toHaveLength(0);
      await hub.setTaskEnabled(once.id, true);
      expect(armed()).toHaveLength(1);

      expect(await hub.deleteTask(once.id)).toBe(true);
      expect(armed()).toHaveLength(0);
      expect(await hub.deleteTask(daily.id)).toBe(true);
      expect(Object.keys(hub.getScheduledTasks())).toEqual(["reflection"]);
      expect(await hub.deleteTask("missing")).toBe(false);
    });
  });

  it("delivers a reminder once per occurrence and marks a one-off done", async () => {
    await inHub("tasks-c", async (hub) => {
      const r = await hub.createTask({ title: "Stretch", kind: "reminder", body: "Stand up and stretch", at: soon() });
      await hub.runTask(r.id, "occ-1");
      await hub.runTask(r.id, "occ-1"); // a repeated delivery of the same occurrence

      const main = await hub.subAgent(Chat, "main");
      const notices = (await main.getMessages()).filter((m) => JSON.stringify(m.parts).includes("Stand up and stretch"));
      expect(notices).toHaveLength(1);

      const [view] = await hub.listTasks();
      expect(view).toMatchObject({ done: true, enabled: false, lastStatus: "ok", nextRunAt: null });
      expect(view?.lastResult).toBe("Reminder: Stand up and stretch");
      await expect(hub.setTaskEnabled(r.id, true)).resolves.toMatchObject({ enabled: true });
    });
  });

  it("delivers a mission's answer once, and drops it if the task was deleted meanwhile", async () => {
    await inHub("tasks-e", async (hub) => {
      const t = await hub.createTask({ title: "Brief", kind: "task", body: "Brief me", repeat: "every day at 08:00" });
      expect(hub.taskStore.begin(t.id, "occ-1")).toBe(true);
      await hub.finishTask(t.id, "ok", "Quiet day in tech.");
      await hub.finishTask(t.id, "ok", "Quiet day in tech."); // replayed after a restart
      const main = await hub.subAgent(Chat, "main");
      const count = async (text: string) =>
        (await main.getMessages()).filter((m) => JSON.stringify(m.parts).includes(text)).length;
      expect(await count("Quiet day in tech.")).toBe(1);
      const [view] = await hub.listTasks();
      expect(view).toMatchObject({ lastStatus: "ok", enabled: true, lastResult: "Brief\n\nQuiet day in tech." });

      expect(hub.taskStore.begin(t.id, "occ-2")).toBe(true);
      await hub.deleteTask(t.id);
      await hub.finishTask(t.id, "ok", "Too late");
      expect(await count("Too late")).toBe(0);
    });
  });

  it("caps active tasks", async () => {
    await inHub("tasks-d", async (hub) => {
      for (let i = 0; i < 50; i++) await hub.createTask({ title: `T${i}`, kind: "reminder", body: "x", repeat: "every day at 09:00" });
      await expect(hub.createTask({ title: "one more", kind: "reminder", body: "x", repeat: "every day at 09:00" })).rejects.toThrow(/50 active tasks/);
    });
  });
});

describe("research jobs", () => {
  const result = { title: "Heat pumps", summary: "Cheaper to run by 2027.", path: "/workspace/research/x.md", sources: 7 };

  it("checks requests and caps running jobs", async () => {
    await inHub("research-a", async (hub) => {
      await expect(hub.startResearch("short?")).rejects.toThrow(/fuller question/);
      await expect(hub.startResearch("What will heat pumps cost to run in 2027?", "pigeon")).rejects.toThrow(/Deliver to/);
      for (let i = 0; i < 3; i++) hub.researchStore.create(`A long enough question number ${i}?`, null);
      await expect(hub.startResearch("What will heat pumps cost to run in 2027?")).rejects.toThrow(/already running/);
    });
  });

  it("also posts the result in the chat that asked, unless that is Main or gone", async () => {
    await inHub("research-chat", async (hub) => {
      const { id } = await hub.createChat();
      const count = async (chat: string, text: string) => (await (await hub.subAgent(Chat, chat)).getMessages()).filter((m) => JSON.stringify(m.parts).includes(text)).length;
      const run = async (chat: string | null, outcome: Parameters<typeof hub.finishResearch>[1]) => {
        const job = hub.researchStore.create("What will heat pumps cost to run in 2027?", "web", null, chat);
        await hub.finishResearch(job.id, outcome);
      };
      await run(id, { ok: true, result });
      expect([await count(id, "Cheaper to run by 2027."), await count("main", "Cheaper to run by 2027.")]).toEqual([1, 1]);
      expect(await count(id, "Open report")).toBe(1);
      expect(hub.state.chats.find((c) => c.id === id)?.preview).toContain("Heat pumps");
      await run(id, { ok: false, error: "Out of steps" });
      expect([await count(id, "Out of steps"), await count("main", "Out of steps")]).toEqual([1, 1]);

      await run("main", { ok: true, result: { ...result, summary: "Asked in Main" } });
      expect(await count("main", "Asked in Main")).toBe(1);

      await hub.deleteChat(id);
      await run(id, { ok: true, result: { ...result, summary: "Chat is gone" } });
      expect(await count("main", "Chat is gone")).toBe(1);
      expect(hub.state.chats.some((c) => c.id === id)).toBe(false);
    });
  });

  it("delivers a finished report once, and nothing for a stopped job", async () => {
    await inHub("research-b", async (hub) => {
      const job = hub.researchStore.create("What will heat pumps cost to run in 2027?", "web");
      await hub.researchProgress(job.id, { stage: "investigating", done: 0, total: 3, current: "Tariffs" });
      expect((await hub.listResearch())[0]?.stage).toBe("Investigating 1 of 3: Tariffs");

      await hub.finishResearch(job.id, { ok: true, result });
      await hub.finishResearch(job.id, { ok: true, result }); // a repeated callback
      const main = await hub.subAgent(Chat, "main");
      const count = async (text: string) => (await main.getMessages()).filter((m) => JSON.stringify(m.parts).includes(text)).length;
      expect(await count("Cheaper to run by 2027.")).toBe(1);
      expect((await hub.listResearch())[0]).toMatchObject({ status: "done", title: "Heat pumps", sources: 7, path: result.path, stage: null });

      const stopped = hub.researchStore.create("Another question that is long enough?", null);
      await hub.stopResearch(stopped.id);
      await hub.finishResearch(stopped.id, { ok: true, result: { ...result, summary: "Should not arrive" } });
      expect(await count("Should not arrive")).toBe(0);
      expect(await hub.deleteResearch(stopped.id)).toBe(true);
      expect((await hub.listResearch()).map((r) => r.id)).toEqual([job.id]);
    });
  });
});
