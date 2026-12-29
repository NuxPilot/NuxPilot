/**
 * What the web app may know about the engine: types only, erased when built. The web app imports
 * them as `@nuxpilot/engine/web-types`, so a change here shows up there as a type error instead
 * of a page that quietly stops matching.
 */
import type { Hub } from "./agents/hub";

export type { ShareView } from "@nuxpilot/db";
export type { Hub } from "./agents/hub";
export type { ChannelsOverview, ChatSummary, HubState, McpServerView, PushDevice } from "./agents/hub/types";
export type { ChatGptStatus } from "./models/chatgpt-signin";
export type { WebSearchStatus } from "./agents/hub/web-search";
export type { BrowserSites } from "./browser-sites";
export type { DocFormat as ExportFormat } from "./export/documents";
export type { ProposalView as LearningProposal, RuleView as LearnedRule, RunView as ReflectionRun } from "./learning/store";
export type { SignalView as LearningSignal } from "./learning/reflect";
export type { ApprovalPolicy } from "./mcp";
export type { ProjectSummary } from "./projects";
export type { ResearchView } from "./research/store";
export type { SkillSummary, VersionDetail as SkillVersionDetail, VersionStatus as SkillVersionStatus } from "./skills/store";
export type { VoiceSettings } from "./channels/voice";
export type { TaskInput, TaskView } from "./tasks/store";

type Answer<K extends keyof Hub> = Hub[K] extends (...args: never[]) => infer R ? Awaited<R> : never;

export type BrowserLiveView = Answer<"browserLiveView">;
export type DiscordStatus = NonNullable<Answer<"setDiscordMode">>;
export type IndexStats = Answer<"indexStats">;
/** A message found by the search box (Ctrl+K). The snippet marks matches «like this». */
export type MessageHit = Answer<"searchMessages">[number];

/** What the hub's download route exports: a workspace file, a chat, or a whole project (zip). */
export type ExportKind = "file" | "chat" | "project";
