import type { TaskInput, TaskView } from "../../tasks/store";
import { Mission } from "../mission";
import { HubService } from "./service";

/** Scheduled reminders and tasks: the list, the timers and each run. */
export class TaskRuns extends HubService {
  async listTasks(): Promise<TaskView[]> {
    const now = Date.now();
    return this.hub.taskStore.all().map((t) => this.hub.taskStore.view(t, now));
  }

  async createTask(input: TaskInput): Promise<TaskView> {
    const fields = this.hub.taskStore.validate(input, await this.hub.ownerTimezone());
    const row = this.hub.taskStore.insert(fields);
    await this.arm(row.id);
    return this.hub.taskStore.view(this.hub.taskStore.get(row.id)!);
  }

  async updateTask(id: string, input: TaskInput): Promise<TaskView> {
    if (!this.hub.taskStore.get(id)) throw new Error("No such task.");
    this.hub.taskStore.replace(id, this.hub.taskStore.validate(input, await this.hub.ownerTimezone()));
    await this.arm(id);
    return this.hub.taskStore.view(this.hub.taskStore.get(id)!);
  }

  async setTaskEnabled(id: string, enabled: boolean): Promise<TaskView> {
    const row = this.hub.taskStore.get(id);
    if (!row) throw new Error("No such task.");
    if (enabled && !row.repeat && (row.at ?? 0) <= Date.now()) throw new Error("That time has passed. Give it a new time instead.");
    this.hub.taskStore.setEnabled(id, enabled);
    await this.arm(id);
    return this.hub.taskStore.view(this.hub.taskStore.get(id)!);
  }

  async deleteTask(id: string): Promise<boolean> {
    const row = this.hub.taskStore.get(id);
    if (!row) return false;
    if (row.once_schedule_id) await this.hub.cancelSchedule(row.once_schedule_id);
    this.hub.taskStore.delete(id);
    await this.hub.internal_reconcileScheduledTasks();
    if (this.hub.hasSubAgent(Mission, `task-${id}`)) await this.hub.deleteSubAgent(Mission, `task-${id}`);
    return true;
  }

  /** Run a task now, in the background (a task's model turn can take minutes). */
  async runTaskNow(id: string): Promise<void> {
    if (!this.hub.taskStore.get(id)) throw new Error("No such task.");
    await this.hub.schedule(0, "runTaskCallback", { id, key: `now-${crypto.randomUUID()}` });
  }

  /** Bring the armed schedules in line with a task's row. */
  async arm(id: string) {
    const row = this.hub.taskStore.get(id);
    if (row?.once_schedule_id) {
      await this.hub.cancelSchedule(row.once_schedule_id);
      this.hub.taskStore.setOnceSchedule(id, null);
    }
    if (row && row.enabled && !row.repeat && row.at) {
      const s = await this.hub.schedule(new Date(row.at), "runTaskCallback", { id, key: `once-${row.at}` });
      this.hub.taskStore.setOnceSchedule(id, s.id);
    }
    await this.hub.internal_reconcileScheduledTasks();
  }

  /** Agents SDK schedule callback (one-off times and "Run now"). */
  async runTaskCallback(payload: { id: string; key: string }) {
    await this.runTask(payload.id, payload.key);
  }

  /**
   * Start one occurrence. A reminder is delivered at once. A task is handed to its Mission as a
   * durable submission and this returns straight away; the Mission calls `finishTask` with the
   * answer. `key` makes a repeated delivery of the same occurrence a no-op.
   */
  async runTask(id: string, key: string): Promise<void> {
    if (!this.hub.taskStore.begin(id, key)) return;
    const task = this.hub.taskStore.get(id)!;
    if (task.kind === "reminder") {
      await this.finishTask(id, "ok", `Reminder: ${task.body}`);
      return;
    }
    try {
      const mission = await this.hub.subAgent(Mission, `task-${id}`);
      if (!(await mission.startOccurrence(task.body, key))) throw new Error("The task could not be started.");
    } catch (err) {
      await this.finishTask(id, "error", err instanceof Error ? err.message : String(err));
    }
  }

  /** An occurrence is over: record it and deliver the result (or say it failed, in the web app only). */
  async finishTask(id: string, status: "ok" | "error", result: string): Promise<void> {
    const task = this.hub.taskStore.get(id);
    if (!task || task.last_status !== "running") return; // deleted, or already reported
    const text = task.kind === "task" && status === "ok" ? `${task.title}\n\n${result}` : result;
    this.hub.taskStore.finish(id, status, text);
    try {
      if (status === "ok") await this.hub.notifyOwner(text, { prefer: task.deliver_to, markdown: task.kind === "task" });
      else {
        console.warn("[task] run failed", JSON.stringify({ id, error: result }));
        await this.hub.notifyOwner(`Scheduled task "${task.title}" failed: ${result}`, { prefer: "web" });
      }
    } finally {
      this.hub.refresh();
    }
  }
}
