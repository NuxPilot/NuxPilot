import { MAIN_CHAT_ID } from "./hub/types";
import { NOTICE_PREFERENCES, withoutEnd } from "@nuxpilot/shared";
import { createAITools } from "@cloudflare/computer/tools/ai-sdk";
import { browserTool, type BrowserTool, type BrowserToolOutput } from "agents/browser/ai-sdk";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { CodeFiles } from "../run-code";
import type { TestReport } from "../skills/forge";
import { describeTasks } from "../tasks/store";
import type { OpenedFile } from "./hub";
import type { HubStub } from "./parent-hub";

/** What the tools need from the chat they belong to. */
export interface ChatToolContext {
  hub: () => Promise<HubStub>;
  chatId: string;
  /** The older part of this chat no longer fits the model, which sees a summary of it (models/fit.ts). */
  summarised: () => Promise<boolean>;
  loader: Env["LOADER"];
  /** The current turn came from a messaging app, not the web app. */
  onMessenger: () => boolean;
  /** The Telegram conversation the current message came from, so a picture can go back there. */
  telegramThread: () => string | null;
}

/** Looking things up: workspace files and past conversations. */
export function workspaceTools(ctx: ChatToolContext): ToolSet {
  return {
    search_files: tool({
      description:
        "Search the owner's shared workspace files (notes, uploads, PDFs, documents) by words and by meaning, so other phrasings are found too. " +
        "Returns matching file paths with snippets; open a file with `read` for the full text (`open_file` for PDFs, images and Office documents). " +
        "In a project chat, the project's own files come first.",
      inputSchema: z.object({
        query: z.string().min(1).describe("Words to search for"),
        limit: z.number().int().min(1).max(20).optional().describe("Maximum files to return (default 8)"),
      }),
      execute: async ({ query, limit }) => {
        const hub = await ctx.hub();
        const hits = await hub.searchDocuments(query, limit ?? 8, ctx.chatId);
        if (!hits.length) return `No workspace files match "${query}".`;
        return hits
          .map((h, i) => `${i + 1}. ${h.path}${h.inProject ? " (this project)" : ""}${h.how === "meaning" ? " · similar meaning, not the same words" : ""}\n   ${h.snippet.replace(/\s+/g, " ")}`)
          .join("\n");
      },
    }),
    search_chats: tool({
      description:
        "Search the owner's past conversations with you (all chats, the main chat included; this one too once its earlier part has been summarised), by words and by meaning. " +
        "Use it when the owner refers to something discussed before that isn't in this chat or your memory, e.g. " +
        "\"what did we decide about the boiler\" or \"the recipe from last week\". Returns matching messages with the chat's " +
        "title, an approximate date and a snippet; read more of a chat with read_chat.",
      inputSchema: z.object({
        query: z.string().min(1).describe("Words to search for; matches word forms (plan, planning)"),
        limit: z.number().int().min(1).max(20).optional().describe("Maximum matches (default 8)"),
      }),
      execute: async ({ query, limit }) => {
        const hits = await (await ctx.hub()).searchChats(query, limit ?? 8, ctx.chatId, await ctx.summarised());
        if (!hits.length) return `No past conversations mention "${query}". Try other words, or ask the owner.`;
        return hits
          .map((h, i) =>
            `${i + 1}. "${h.title}"${h.archived ? " (archived)" : ""} · ${h.day} · ${h.role === "user" ? "owner" : "you"}${h.how === "meaning" ? " · similar meaning, not the same words" : ""}\n` +
            `   ${h.snippet}\n   chat_id: ${h.chatId}, message_id: ${h.messageId}`,
          )
          .join("\n");
      },
    }),
    read_chat: tool({
      description:
        "Read part of a past conversation found with search_chats: the messages around message_id, or the last " +
        "messages when it is left out. Text only; images and tool results are not included.",
      inputSchema: z.object({
        chat_id: z.string().min(1),
        message_id: z.string().optional().describe("From search_chats. Leave out for the end of the chat."),
      }),
      execute: async ({ chat_id, message_id }) => (await ctx.hub()).readChat(chat_id, message_id ?? null),
    }),
    open_file: tool({
      description:
        "Open a workspace file kept in file storage: uploads, images, PDFs and Office documents, whose `read` shows a " +
        "placeholder starting with #nuxpilot-r2. PDFs, Word, Excel and similar documents come back as their full text; images as the " +
        "picture plus a description.",
      inputSchema: z.object({ path: z.string().min(1).describe("Workspace path, e.g. /workspace/uploads/2026-12-24/report.pdf") }),
      execute: async ({ path }): Promise<OpenedFile> => (await ctx.hub()).openStoredFile(path),
      toModelOutput: ({ output }) => {
        if ("error" in output) return { type: "error-text", value: output.error };
        const head = `${output.path} (${output.mediaType}, ${output.size} bytes)`;
        if (!output.data) return { type: "text", value: `${head}:\n\n${output.text ?? ""}` };
        // An image: the picture for models that see, and its description for those that don't.
        return {
          type: "content",
          value: [
            { type: "text", text: output.text ? `${head}\n\n${output.text}` : `Opened ${head}.` },
            { type: "file", data: { type: "data", data: output.data }, mediaType: output.mediaType, filename: output.name },
          ],
        };
      },
    }),
  };
}

/**
 * A call refused in beforeToolCall gets the reason as its output: a sentence, not the tool's own
 * kind of result. A tool that turns its result into text for the model (web_fetch renders a page)
 * would fail on it, and end the reply. So a sentence goes to the model as it is.
 */
export function refusalsAsText(tools: ToolSet): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, t]) => {
      const render = t.toModelOutput;
      if (!render) return [name, t];
      const toModelOutput = (o: Parameters<typeof render>[0]) => (typeof o.output === "string" ? { type: "text" as const, value: o.output } : render(o));
      return [name, { ...t, toModelOutput } as typeof t];
    }),
  );
}

/**
 * Think's `delete`, whose answer also says how many items the folder still holds, so the model has
 * no need to guess. Only a number: file names can come from outside, and this tool's output is
 * trusted (safety.ts).
 */
export function deleteTool(ctx: Pick<ChatToolContext, "hub">, workspace: Parameters<typeof createAITools>[0]["workspace"]): ToolSet[string] {
  const base = createAITools({ workspace }).delete!;
  return {
    ...base,
    execute: async (input: { path: string }, options: never) => {
      const out = (await (base.execute as (i: unknown, o: unknown) => unknown)(input, options)) as object;
      if (!out || typeof out !== "object" || "error" in out) return out;
      const folder = withoutEnd(input.path, "/").replace(/\/[^/]*$/, "");
      try {
        const left = (await (await ctx.hub()).codeListFiles(folder)).length;
        return { ...out, folder: left ? `${folder} is not empty: it still holds ${left} item${left === 1 ? "" : "s"}` : `${folder} is now empty` };
      } catch {
        return out;
      }
    },
  } as ToolSet[string];
}

/** Workspace files for run_code, through the hub (which keeps big files in R2). */
export function codeFiles(ctx: Pick<ChatToolContext, "hub">): CodeFiles {
  const { hub } = ctx;
  return {
    read: async (path) => (await hub()).codeReadFile(path),
    write: async (path, content) => (await hub()).codeWriteFile(path, content),
    list: async (dir) => (await hub()).codeListFiles(dir),
  };
}

/**
 * Hand a piece of work to a Helper (a short-lived agent the hub runs) and wait for its answer.
 * Several calls in one step run side by side. Stopping this chat stops its helpers.
 */
export function delegateTool(ctx: ChatToolContext): ToolSet[string] {
  return tool({
    description:
      "Hand a self-contained piece of work to a helper, which does it on its own and returns the result. Call it several times in " +
      "one step to run independent pieces in parallel (for example, compare three products: one helper per product). Helpers can " +
      "search and read the web, search and read or write workspace files, and run code; they can't use the browser, connectors, " +
      "memory or tasks, and can't ask questions, so give each one everything it needs: the goal, the details, and what to return. " +
      "For a single quick lookup, do it yourself instead.",
    inputSchema: z.object({
      task: z.string().min(10).max(4000).describe("The whole job for the helper, self-contained"),
      label: z.string().max(60).optional().describe("A few words shown to the owner, e.g. 'Prices at Shop A'"),
    }),
    execute: async ({ task }, { abortSignal }) => {
      const hub = await ctx.hub();
      const id = `helper-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const stop = () => void hub.stopHelper(id).catch(() => {});
      abortSignal?.addEventListener("abort", stop, { once: true });
      try {
        return await hub.runHelper(id, task, ctx.chatId);
      } finally {
        abortSignal?.removeEventListener("abort", stop);
      }
    },
  });
}

export function imageTool(ctx: ChatToolContext): ToolSet[string] {
  return tool({
    description:
      "Make a picture from a text description (FLUX on Workers AI, 1024×1024). Write the prompt as one or two vivid sentences: " +
      "subject, style (photo, watercolour, flat icon…), lighting, colours and composition. Text inside images often comes out garbled. " +
      "The picture is saved under /workspace/images and shown to the owner, so don't describe it at length or repeat the path unless asked.",
    inputSchema: z.object({
      prompt: z.string().min(3).max(2000).describe("What to draw"),
      name: z.string().max(60).optional().describe("Short file name, e.g. 'fox-logo'"),
    }),
    execute: async ({ prompt, name }) => {
      return (await ctx.hub()).generateImage({ prompt, name: name ?? null, fromChat: ctx.chatId, telegramThread: ctx.telegramThread() });
    },
  });
}

/** Scheduling: reminders and tasks Pilot runs later, delivered like other messages it starts. */
export function taskTools(ctx: ChatToolContext): ToolSet {
  const { hub } = ctx;
  return {
    schedule_task: tool({
      description:
        "Schedule something for later, once or repeating. kind 'reminder' delivers `text` as it is, with no model call " +
        "(\"Remind me to call Sam\"). kind 'task' is instructions you will carry out yourself at that time, unattended, with " +
        "web search, fetch, files and the browser but no one to ask, and the result is delivered (\"Every weekday at 8, " +
        "brief me on AI news\"). Write task instructions so they make sense on their own later, and say only what to " +
        "produce: delivery is automatic, so put where it goes in `deliver_to`, never in the text. Give `repeat` OR `at`. " +
        "Times are in the owner's timezone unless you pass `timezone`. Confirm what you scheduled and when it next runs.",
      inputSchema: z.object({
        title: z.string().min(1).max(80).describe("Short name, e.g. 'Morning AI brief'"),
        kind: z.enum(["reminder", "task"]),
        text: z.string().min(1).max(4000).describe("The reminder's words, or the task's instructions"),
        repeat: z
          .string()
          .optional()
          .describe("'every N minutes' (15+), 'every N hours', 'every day at HH:MM', 'every weekday at HH:MM', 'every week on monday,thursday at HH:MM'"),
        at: z.string().optional().describe("One-off local time 'YYYY-MM-DDTHH:MM' (or ISO with an offset)"),
        timezone: z.string().optional().describe("IANA timezone, only if not the owner's"),
        deliver_to: z
          .enum(NOTICE_PREFERENCES)
          .optional()
          .describe("Where to deliver besides the web app. Default 'auto': the app the owner used most recently"),
      }),
      execute: async (a) => {
        const t = await (await hub()).createTask({
          title: a.title,
          kind: a.kind,
          body: a.text,
          repeat: a.repeat ?? null,
          at: a.at ?? null,
          timezone: a.timezone ?? null,
          deliverTo: a.deliver_to ?? null,
        });
        return `Scheduled [${t.id}] "${t.title}" (${t.repeat ?? "once"}). Next run: ${t.nextRunText} (${t.timezone}).`;
      },
    }),
    research: tool({
      description:
        "Start a deep research job in the background: you plan sub-questions, investigates each with several sources, " +
        "and writes a cited report saved to Files, with a summary delivered when it is done (usually 5 to 20 minutes). " +
        "Use it for questions that need many sources or a thorough written answer; answer quick questions yourself. " +
        "After starting, tell the owner it is running and where the result will arrive.",
      inputSchema: z.object({
        question: z.string().min(10).max(2000).describe("The question, with any scope, timeframe or angle the owner gave"),
        deliver_to: z.enum(NOTICE_PREFERENCES).optional().describe("Where to deliver besides the web app (default: automatic)"),
      }),
      execute: async ({ question, deliver_to }) => {
        const h = await hub();
        const r = await h.startResearch(question, deliver_to ?? null, await h.chatProjectId(ctx.chatId), ctx.chatId);
        const here = ctx.chatId === MAIN_CHAT_ID ? "in Main" : "in this chat and in Main";
        return `Research [${r.id}] started. The summary will arrive ${here}${r.deliverTo === "web" ? "" : " and the owner's chosen app"}; the full report is saved under ${r.folder}/.`;
      },
    }),
    list_tasks: tool({
      description: "List the owner's scheduled reminders and tasks with their ids and next run times.",
      inputSchema: z.object({}),
      execute: async () => describeTasks(await (await hub()).listTasks()),
    }),
    cancel_task: tool({
      description: "Delete a scheduled reminder or task by id (from list_tasks). To change one, cancel it and schedule it again.",
      inputSchema: z.object({ id: z.string().min(1) }),
      execute: async ({ id }) => ((await (await hub()).deleteTask(id)) ? `Deleted ${id}.` : `No task ${id}.`),
    }),
  };
}

/** Skill authoring: Pilot writes a skill, the hub tests it, the owner reviews it in Skills. */
export function forgeTools(ctx: ChatToolContext): ToolSet {
  const file = z.object({ path: z.string(), content: z.string() });
  return {
    propose_skill: tool({
      description:
        "Write or update a reusable skill (Agent Skills format) for the owner to review. Use it when the owner asks for " +
        "a skill, or a task will clearly recur and code would do it more reliably. `instructions` is the SKILL.md body: " +
        "when to use the skill and how, step by step. Scripts are optional: `scripts/<name>.js` modules that " +
        "`export default async function run(input, ctx)` and return JSON; ctx.files holds the references by path, " +
        "ctx.log(...) records a log line. Scripts have no network unless you list exact hostnames in allowedHosts; " +
        "`fetch` then reaches only those. Never put API keys in code: name them in `secrets` (UPPER_SNAKE) and the " +
        "owner adds them under Skills, tied to hosts; they are added to requests to those hosts, scripts never see " +
        "them. Every script needs fixtures (input plus a subset of the expected output, or expectError). The " +
        "fixtures run now and the report comes back: fix failures and propose again. Proposing a skill with an " +
        "existing name proposes its next version (read its current files with read_skill_resource first). Nothing " +
        "is used until the owner approves it on the Skills page; tell them it is waiting there.",
      inputSchema: z.object({
        name: z.string().describe("lowercase-with-hyphens, e.g. currency-convert"),
        description: z.string().describe("What it does and when to use it (shown in the skills catalog)"),
        instructions: z.string().describe("SKILL.md body in Markdown"),
        scripts: z.array(file).default([]).describe("scripts/<name>.js files"),
        references: z.array(file).default([]).describe("references/<name>.md|txt|json|csv files"),
        allowedHosts: z.array(z.string()).default([]).describe("Exact hostnames scripts may fetch"),
        secrets: z.array(z.string()).default([]).describe("Names of owner-provided secrets, e.g. OPENWEATHER_KEY"),
        fixtures: z
          .array(
            z.object({
              name: z.string(),
              script: z.string().describe("Path of the script it runs"),
              input: z.unknown(),
              expect: z.unknown().optional().describe("Expected output; objects match as a subset"),
              expectError: z.boolean().optional().describe("True when the script should throw"),
            }),
          )
          .default([]),
        note: z.string().optional().describe("One line for the owner: what changed and why"),
      }),
      execute: async ({ note, ...draft }) => {
        if (ctx.onMessenger()) return "Skill authoring is only available in the web app. Ask the owner to continue there.";
        try {
          const hub = await ctx.hub();
          // Typed by hand: the RPC stub type turns the report's `unknown` fields into never.
          const r = (await hub.proposeSkill(draft as never, note ?? null)) as unknown as { name: string; version: number; report: TestReport | null };
          const head = `Stored ${r.name} version ${r.version} for review.`;
          if (!r.report) return `${head} It has no scripts, so there was nothing to test. The owner can approve it on the Skills page.`;
          const failures = r.report.results
            .filter((x) => !x.pass)
            .map((x) => `- ${x.name} (${x.script}): ${x.reason ?? ""}${x.error ? ` Error: ${x.error}` : ""}${x.output !== undefined ? ` Output: ${JSON.stringify(x.output).slice(0, 400)}` : ""}`);
          if (failures.length && r.report.withoutSecrets) {
            return `${head} Tests: ${r.report.passed} passed, ${r.report.failed} failed. They ran without the skill's secrets, which are only used once the owner has looked at the code, so tests that need one can't pass yet. Fix any failure that isn't about a missing key. Then tell the owner to add the secrets and press "Run tests again" on the Skills page:\n${failures.join("\n")}`;
          }
          return failures.length
            ? `${head} Tests: ${r.report.passed} passed, ${r.report.failed} failed. It cannot be approved until they pass:\n${failures.join("\n")}`
            : `${head} All ${r.report.passed} tests passed. The owner can review and approve it on the Skills page.`;
        } catch (err) {
          return `Not stored: ${err instanceof Error ? err.message : String(err)}`;
        }
      },
    }),
    learn_skill: tool({
      description:
        "Learn a skill from a source the owner points to: a web page (a guide, docs, a how-to), a PDF (a link, or a workspace path " +
        "like /workspace/uploads/…/guide.pdf), or a public GitHub repository. A repository or folder that already holds an Agent " +
        "Skill (SKILL.md) is copied as it is; anything else is read and turned into a skill, keeping the source as a reference. " +
        "The skill waits for the owner's approval on the Skills page; tell them so. For a repository with several skills, it " +
        "lists them: ask the owner which one, then pass that folder's link.",
      inputSchema: z.object({
        source: z.string().min(3).max(2000).describe("https:// link, GitHub repository or folder link, or /workspace/… file path"),
        focus: z.string().max(500).optional().describe("What the skill should help with, if the source covers more than that"),
        name: z.string().max(100).optional().describe("The skill's name, only when the owner says what to call it, e.g. currency-convert"),
      }),
      execute: async ({ source, focus, name }) => {
        if (ctx.onMessenger()) return "Learning skills is only available in the web app. Ask the owner to continue there.";
        try {
          const r = await (await ctx.hub()).learnSkill(source, focus ?? null, ctx.chatId, name ?? null);
          const how = r.imported ? "Copied the skill as written" : "Wrote a skill";
          const skipped = r.skipped.length ? ` Left out ${r.skipped.length} script file(s): scripts need tests, so add them later with propose_skill if the owner wants.` : "";
          return `${how} from ${r.from}: "${r.name}" version ${r.version}, waiting for the owner's approval on the Skills page.${skipped}`;
        } catch (err) {
          return `Not learned: ${err instanceof Error ? err.message : String(err)}`;
        }
      },
    }),
  };
}

/**
 * The browser lives on the hub (Browser Run needs a top-level object), so this tool takes the
 * SDK tool's description, schema and model output, and runs the code on the hub in this chat's tab.
 */
export function hubBrowserTool(ctx: ChatToolContext) {
  const template = browserTool({
    browser: { name: "hub", connect: () => Promise.reject(new Error("runs on the hub")) },
    loader: ctx.loader,
  });
  const t: BrowserTool = {
    ...template,
    execute: async ({ code }): Promise<BrowserToolOutput> => {
      const hub = await ctx.hub();
      return (await hub.runBrowser(ctx.chatId, code)) as BrowserToolOutput;
    },
  };
  return t;
}
