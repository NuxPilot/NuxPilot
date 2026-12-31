import { DynamicWorkerExecutor } from "@cloudflare/codemode";
import { createCodeTool } from "@cloudflare/codemode/ai";
import { withoutEnd } from "@nuxpilot/shared";
import { tool, type Tool, type ToolSet } from "ai";
import { z } from "zod";

/**
 * `run_code`: the assistant writes a JavaScript async arrow function and it runs in a fresh
 * Dynamic Worker (Cloudflare's $5 plan, no containers). Inside, `codemode.*` calls a chosen set
 * of the assistant's own tools; nothing else reaches out:
 *
 * - No network: `fetch` and `connect` throw (globalOutbound null). Pages come through
 *   `codemode.web_fetch`, which already runs in the assistant and is outside content as usual.
 * - Only tools that are safe to call without the owner seeing each call: reading and writing
 *   workspace files, web search and fetch, file and chat search. Nothing that changes memory,
 *   tasks, skills, connectors or the browser, and no tool the taint gate (safety.ts) would block,
 *   so code can't get round it.
 * - 30 seconds wall clock and a CPU cap, so `while (true) {}` stops too.
 *
 * The tool's own output taints the turn like any other (safety.ts), since it may carry what the
 * code fetched or read. When the code called nothing that reads, the output says `selfContained`
 * and doesn't. A run that failed the same way is reported through `failedAlone`.
 */

export const RUN_CODE_TIMEOUT_MS = 30_000;
const CPU_MS = 10_000;
const MAX_OUTPUT_CHARS = 20_000;
const MAX_FILE_CHARS = 200_000;

/** Workspace files for code: plain text in and out, under /workspace only. */
export interface CodeFiles {
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  list(dir: string): Promise<{ name: string; type: "file" | "dir"; size: number }[]>;
}

/** A path inside /workspace, tidied; throws for anything else. */
export const workspacePath = (p: string) => {
  const path = withoutEnd(p.trim(), "/") || "/workspace";
  if (!(path === "/workspace" || path.startsWith("/workspace/")) || path.split("/").includes("..")) {
    throw new Error("Paths must be inside /workspace");
  }
  return path;
};

/** The file tools code gets, as AI SDK tools (codemode exposes them as `codemode.<name>`). */
export function fileTools(files: CodeFiles): ToolSet {
  return {
    read_file: tool({
      description: "Read a text file from the workspace. Files kept in file storage (PDFs, images) show a placeholder: use open_file outside code for those.",
      inputSchema: z.object({ path: z.string().describe("e.g. /workspace/notes/todo.md") }),
      execute: async ({ path }) => {
        const text = await files.read(workspacePath(path));
        return text.length > MAX_FILE_CHARS ? `${text.slice(0, MAX_FILE_CHARS)}\n… [cut at ${MAX_FILE_CHARS} characters]` : text;
      },
    }),
    write_file: tool({
      description: "Write a text file in the workspace (creates folders as needed, replaces an existing file).",
      inputSchema: z.object({ path: z.string(), content: z.string().max(2_000_000) }),
      execute: async ({ path, content }) => {
        await files.write(workspacePath(path), content);
        return `Wrote ${path} (${content.length} characters)`;
      },
    }),
    list_files: tool({
      description: "List a workspace folder: names, whether each is a file or folder, and sizes.",
      inputSchema: z.object({ dir: z.string().optional().describe("Default /workspace") }),
      execute: async ({ dir }) => files.list(workspacePath(dir ?? "/workspace")),
    }),
  };
}

const DESCRIPTION = `Run JavaScript to work something out: calculations, dates, parsing and transforming text, CSV or JSON, or combining several lookups in one go. Prefer it to doing arithmetic or data wrangling in your head.

Write an async arrow function in plain JavaScript (no TypeScript) that returns the result, for example:
async () => { const csv = await codemode.read_file({ path: "/workspace/data.csv" }); return csv.split("\\n").length; }

Inside the function you can call these, and nothing else outside the sandbox:
{{types}}

Rules: no network (fetch() throws; use codemode.web_fetch), no npm packages, ${RUN_CODE_TIMEOUT_MS / 1000} seconds at most. console.log output is returned with the result. Return plain data (strings, numbers, arrays, objects). Files written here are the owner's real files.`;

/** Cut long results so one run can't flood the context. */
function clip(output: { result: unknown; logs?: string[] }) {
  const json = JSON.stringify(output.result ?? null) ?? "null";
  const logs = (output.logs ?? []).slice(0, 100).map((l) => l.slice(0, 1_000));
  if (json.length <= MAX_OUTPUT_CHARS) return { result: output.result ?? null, logs };
  return { result: `${json.slice(0, MAX_OUTPUT_CHARS)} … [cut: the result was ${json.length} characters; return less]`, logs };
}

export function runCodeTool(opts: {
  loader: WorkerLoader;
  tools: ToolSet;
  /** This call failed, and its code had read nothing: the error holds nothing from outside. */
  failedAlone?: (toolCallId: string) => void;
}): Tool {
  const executor = new DynamicWorkerExecutor({
    loader: opts.loader,
    timeout: RUN_CODE_TIMEOUT_MS,
    globalOutbound: null,
    limits: { cpuMs: CPU_MS },
  });
  const make = (tools: ToolSet) => createCodeTool({ tools, executor, description: DESCRIPTION });
  return {
    ...make(opts.tools),
    execute: async (input: { code: string }, options: Parameters<NonNullable<Tool["execute"]>>[1]) => {
      let read = false;
      // Code calls tools with their input only; the web tools also need this call's options.
      const tools = Object.fromEntries(
        Object.entries(opts.tools).map(([name, t]) => {
          const run = t.execute as ((i: unknown, o: unknown) => unknown) | undefined;
          if (!run) return [name, t];
          const execute = (i: unknown) => {
            if (name !== "write_file") read = true;
            return run(i, options);
          };
          return [name, { ...t, execute }];
        }),
      ) as ToolSet;
      let out: { result: unknown; logs?: string[] };
      try {
        out = (await make(tools).execute!(input, options as never)) as typeof out;
      } catch (err) {
        if (!read) opts.failedAlone?.(options.toolCallId);
        throw err;
      }
      return { ...clip(out), ...(read ? {} : { selfContained: true }) };
    },
  } as Tool;
}
