import type { TurnConfig, TurnContext } from "@cloudflare/think";
import type { ModelRole } from "../models/registry";
import { currentStep, type PriorReport, type ResearchProgress, type ResearchResult } from "../research/report";
import { Chat } from "./chat";
import { parentHub } from "./parent-hub";

const RESEARCH_PROMPT = `## Research job
You are running a deep research job for the owner in the background. They are not watching: do not ask questions. Each message gives you one step (plan, investigate a sub-question, or write the report); do that step thoroughly and answer in the structured form asked for. Cite sources by URL, prefer primary and recent ones, and never invent facts or links.`;

/**
 * One deep research job (facet `research-<id>` of the hub). It starts `ResearchWorkflow`,
 * whose `step.prompt()` turns run in this conversation, and relays the workflow's progress and
 * result to the hub.
 */
export class Researcher extends Chat {
  protected override readonly unattended = true;
  protected override readonly modelAgent = "research";
  // Research runs on the background model when one is saved, else the chat model.
  protected override readonly mainRoles: readonly ModelRole[] = ["background", "chat"];
  protected override readonly backupRoles: readonly ModelRole[] = ["background_fallback", "chat_fallback"];
  /** Investigating takes many searches and fetches per step. */
  override maxSteps = 25;

  get researchId(): string {
    return this.name.replace(/^research-/, "");
  }

  override getSystemPrompt() {
    return `${super.getSystemPrompt()}\n\n${RESEARCH_PROMPT}`;
  }

  /** Each step starts afresh: the model gets the current step only, not the pages earlier steps read. */
  override async beforeTurn(ctx: TurnContext): Promise<TurnConfig | void> {
    const messages = currentStep(ctx.messages);
    const config = await super.beforeTurn({ ...ctx, messages });
    return { ...config, messages: config?.messages ?? messages };
  }

  /** Think makes the last step of a workflow's turn give the structured answer. */
  override beforeStep(): void {}

  /** The workflow owns the results: nothing goes to the chat list. */
  override async onChatResponse(): Promise<void> {}

  async begin(question: string, dir?: string): Promise<string> {
    // From a sub-agent, the binding is the root agent's.
    return this.runWorkflow("RESEARCH_WORKFLOW", { question, ...(dir ? { dir } : {}) }, { agentBinding: "Hub" });
  }

  async stop(workflowId: string): Promise<void> {
    await this.terminateWorkflow(workflowId).catch(() => {});
  }

  /** Called by the workflow's `prior` step: earlier reports this job can build on. */
  async priorReports(): Promise<PriorReport[]> {
    return (await parentHub(this)).priorReports(this.researchId);
  }

  /** Called by the workflow's `save` step. */
  async saveReport(fileName: string, markdown: string, folder?: string): Promise<string> {
    // Jobs started before projects existed, or outside one, save to /workspace/research.
    const dir = folder && /^\/workspace\/projects\/[a-z0-9-]+$/.test(folder) ? folder : "/workspace/research";
    await this.workspace.fs.mkdir(dir, { recursive: true });
    const path = `${dir}/${fileName}`;
    await this.workspace.fs.writeFile(path, new TextEncoder().encode(markdown));
    return path;
  }

  override async onWorkflowProgress(_name: string, _id: string, progress: unknown): Promise<void> {
    await (await parentHub(this)).researchProgress(this.researchId, progress as ResearchProgress);
  }

  /** The workflow's real state, for settling a job whose result never arrived. */
  async workflowState(workflowId: string): Promise<{ status: string; output?: unknown; error?: string }> {
    const st = await this.getWorkflowStatus("RESEARCH_WORKFLOW", workflowId);
    return { status: st.status, output: st.output, error: st.error ? `${st.error.name}: ${st.error.message}` : undefined };
  }

  /** Called by the workflow's last step (`deliver`): hand the result to the hub. */
  async deliver(result: ResearchResult): Promise<void> {
    await (await parentHub(this)).finishResearch(this.researchId, { ok: true, result });
  }

  /** Delivery happens in the workflow's `deliver` step; nothing to do here. */
  override async onWorkflowComplete(): Promise<void> {}

  override async onWorkflowError(_name: string, _id: string, error: string): Promise<void> {
    try {
      await (await parentHub(this)).finishResearch(this.researchId, { ok: false, error });
    } catch (err) {
      console.error("[research] could not report failure", this.researchId, err instanceof Error ? err.stack : err);
      throw err;
    }
  }
}
