import { ThinkWorkflow, type ThinkWorkflowStep } from "@cloudflare/think/workflows";
import type { AgentWorkflowEvent } from "agents/workflows";
import type { Researcher } from "../agents/researcher";

/**
 * Deep research: plan → investigate each sub-question → write a report. Every model step is a
 * durable `step.prompt()` turn in the job's `Researcher` (a facet of the owner's hub), so a
 * deploy or eviction mid-way resumes where it stopped instead of starting over. The report is
 * saved to the workspace and the result goes back to the Researcher (`onWorkflowComplete`),
 * which hands it to the hub for delivery.
 */

import {
  type Answered,
  collectSources,
  findingSchema,
  investigatePrompt,
  planPrompt,
  planSchema,
  renderReport,
  reportFileName,
  reportPrompt,
  reportSchema,
  type ResearchParams,
  type ResearchProgress,
  type ResearchResult,
} from "./report";
import { promptStep } from "../structured-step";

export type { ResearchParams, ResearchProgress, ResearchResult } from "./report";

export class ResearchWorkflow extends ThinkWorkflow<Researcher, ResearchParams, ResearchProgress> {
  async run(event: AgentWorkflowEvent<ResearchParams>, step: ThinkWorkflowStep): Promise<ResearchResult> {
    const { question, dir } = event.payload;

    await this.reportProgress({ stage: "planning" });
    // Earlier reports to build on (the project's, or the closest past research). Read once, in a
    // durable step, so a resumed job plans and writes against the same list.
    const prior = await step.do("prior", async () => this.agent.priorReports().catch(() => []));
    const plan = await promptStep(step, "plan", { prompt: planPrompt(question, prior), output: planSchema, timeout: "20 minutes" });

    const done: Answered[] = [];
    for (const [i, sub] of plan.questions.entries()) {
      await this.reportProgress({ stage: "investigating", done: i, total: plan.questions.length, current: sub });
      const finding = await promptStep(step, "investigate", {
        key: String(i),
        prompt: investigatePrompt(question, sub, i, plan.questions.length, done),
        output: findingSchema,
        timeout: "30 minutes",
      });
      done.push({ question: sub, finding });
    }
    const findings = done.map((d) => d.finding);

    await this.reportProgress({ stage: "writing" });
    const report = await promptStep(step, "report", { prompt: reportPrompt(question, prior, done), output: reportSchema, timeout: "30 minutes" });

    // The date comes from a durable step so a retry writes the same file.
    const date = new Date(await step.do("date", async () => Date.now()));
    const path = await step.do("save", async () =>
      this.agent.saveReport(reportFileName(report.title, date), renderReport(question, report, findings, date, await this.agent.assistantName(), prior), dir),
    );
    const result = { title: report.title.trim(), summary: report.summary.trim(), path, sources: collectSources(findings).length };
    // Delivered from a durable step (retried, errors visible on the instance) rather than from
    // the completion callback, which failed opaquely when it went on to call the hub.
    await step.do("deliver", async () => this.agent.deliver(result));
    return result;
  }
}
