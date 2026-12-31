import { baseName } from "@nuxpilot/shared";
import type { UIMessage } from "ai";

// How a tool call reads in the chat: its line, icon, details and pictures.

export type Part = UIMessage["parts"][number];
export type ToolPart = Part & { type: string; toolCallId: string; state: string; input?: unknown; output?: unknown; errorText?: string; approval?: { id?: string } };

export const isTool = (p: Part): p is ToolPart => p.type.startsWith("tool-") || p.type === "dynamic-tool";
export const toolName = (p: ToolPart) => (p.type === "dynamic-tool" ? String((p as { toolName?: string }).toolName ?? "tool") : p.type.slice(5));

/** The engine's taint gate answered instead of running the tool (workers/engine/src/safety.ts). */
export const toolBlocked = (p: ToolPart) => p.state === "output-available" && typeof p.output === "string" && p.output.startsWith("Blocked for safety");

/** The skill tools answer in words: anything but these means no skill was saved (workers/engine/src/agents/chat-tools.ts). */
const SKILL_SAVED = /^(Stored |Copied the skill|Wrote a skill)/;
export const toolNotDone = (p: ToolPart) =>
  ["propose_skill", "learn_skill"].includes(toolName(p)) && p.state === "output-available" && !toolBlocked(p) && typeof p.output === "string" && !SKILL_SAVED.test(p.output);

/** What a blocked call would have done: never word it as if it had happened. */
const blockedVerbs: Record<string, string> = {
  set_context: "Save to memory",
  schedule_task: "Schedule a task",
  cancel_task: "Cancel a task",
  propose_skill: "Propose a skill",
  learn_skill: "Learn a skill",
  delete: "Delete",
  web_fetch: "Read",
  browser: "Use the browser",
};

export function toolSummary(p: ToolPart) {
  const i = (p.input ?? {}) as Record<string, unknown>;
  const name = toolName(p);
  if (toolBlocked(p)) {
    if (name.startsWith("mcp_")) return `Connector: ${name.slice(4)}`;
    const what = name === "delete" ? i.path : name === "web_fetch" ? (i.url ?? "a web page") : undefined;
    return `${blockedVerbs[name] ?? name}${typeof what === "string" ? ` ${what}` : ""}`;
  }
  if (name === "web_search" && i.query) return `Searched the web for “${i.query}”`;
  if (name === "web_fetch" && i.url) return `Read ${i.url}`;
  if (name === "set_context") {
    const where = i.label === "notes" ? "its notes" : i.label === "memory" ? "memory about you" : "memory";
    return i.action === "append" ? `Added to ${where}` : `Updated ${where}`;
  }
  if (name === "search_files" && i.query) return `Searched files for “${i.query}”`;
  if (name === "browser") return "Used the browser";
  if (name === "run_code") return "Ran JavaScript";
  if (name === "generate_image") return "Made a picture";
  const saved = p.state === "output-available" && !toolNotDone(p);
  if (name === "learn_skill" && i.source) return `${saved ? "Learned" : "Learn"} a skill from ${i.source}`;
  if (name === "propose_skill" && i.name) return `${saved ? "Wrote" : "Write"} the skill “${i.name}”`;
  if (name === "delegate") {
    const label = typeof i.label === "string" && i.label.trim() ? i.label.trim() : typeof i.task === "string" ? i.task.slice(0, 60) : "";
    return `Helper: ${label}`.trim();
  }
  const words = (k: string) => (typeof i[k] === "string" ? (i[k] as string).trim() : "");
  const quoted = (k: string) => (words(k) ? ` “${words(k)}”` : "");
  // The file's name is enough here; its full path is in the details. Deleting names the place too.
  const fileVerbs: Record<string, string> = { read: "Read", open_file: "Opened", write: "Wrote", edit: "Edited" };
  if (fileVerbs[name]) return words("path") ? `${fileVerbs[name]} ${baseName(words("path"))}` : `${fileVerbs[name]} a file`;
  if (name === "delete") return `Deleted ${words("path").replace(/^\/workspace\//, "")}`.trim();
  if (name === "ls") return /^\/?(workspace\/?)?$/.test(words("path")) ? "Looked through your files" : `Looked in the folder ${baseName(words("path"))}`;
  if (name === "find") return `Looked for files named${quoted("pattern")}`;
  if (name === "grep") return `Searched inside files for${quoted("pattern")}`;
  if (name === "search_chats") return `Searched past chats for${quoted("query")}`;
  if (name === "read_chat") return "Read a past chat";
  if (name === "list_tasks") return "Checked your tasks";
  if (name === "schedule_task") return `${saved ? "Scheduled" : "Schedule"}${quoted("title") || " a task"}`;
  if (name === "cancel_task") return saved ? "Cancelled a task" : "Cancel a task";
  if (name === "research") return saved ? "Started research" : "Start research";
  if (name === "activate_skill") return `Used the skill${quoted("name")}`;
  if (name === "read_skill_resource") return `Read a file of the skill${quoted("name")}`;
  if (name === "run_skill_script") return `Ran the skill${quoted("name")}`;
  if (name.startsWith("mcp_")) return `Connector: ${name.slice(4)}`;
  return name.charAt(0).toUpperCase() + name.slice(1).replaceAll("_", " ");
}

/** What a tool is for, in the owner's words: what didn't work, on the Learned page. */
const TOOL_USE: Record<string, string> = {
  web_search: "Searching the web",
  web_fetch: "Reading a web page",
  browser: "Using the browser",
  run_code: "Running code",
  generate_image: "Making a picture",
  set_context: "Saving to memory",
  search_files: "Searching your files",
  open_file: "Opening a file",
  read: "Reading a file",
  write: "Writing a file",
  edit: "Editing a file",
  delete: "Deleting a file",
  ls: "Looking through your files",
  find: "Looking for a file",
  grep: "Searching inside files",
  search_chats: "Searching past chats",
  read_chat: "Reading a past chat",
  list_tasks: "Checking your tasks",
  schedule_task: "Scheduling a task",
  cancel_task: "Cancelling a task",
  research: "Starting research",
  delegate: "Using a helper",
  learn_skill: "Learning a skill",
  propose_skill: "Writing a skill",
  activate_skill: "Using a skill",
  read_skill_resource: "Using a skill",
  run_skill_script: "Using a skill",
};

export function toolFailure(tool: string | null, skill?: string | null): string {
  if (skill) return `The skill “${skill}” didn't work`;
  if (tool?.startsWith("mcp_") || tool?.startsWith("tool_")) return "Using a connector didn't work";
  return `${(tool && TOOL_USE[tool]) || "Something I tried"} didn't work`;
}

export function toolIcon(p: ToolPart) {
  const name = toolName(p);
  if (name.startsWith("web_")) return "i-lucide-globe";
  if (name === "browser") return "i-lucide-app-window";
  if (name === "run_code") return "i-lucide-square-terminal";
  if (name === "delegate") return "i-lucide-users";
  if (name === "generate_image") return "i-lucide-image";
  if (name === "learn_skill" || name === "propose_skill") return "i-lucide-graduation-cap";
  if (name === "set_context") return "i-lucide-brain";
  if (name.startsWith("mcp_")) return "i-lucide-plug";
  return "i-lucide-file-text";
}

export const toolRunning = (p: ToolPart) => p.state === "input-streaming" || p.state === "input-available";
export const toolFailed = (p: ToolPart) => p.state === "output-error" || Boolean(browserError(p)) || toolBlocked(p) || toolNotDone(p);

export function toolSuffix(p: ToolPart) {
  if (p.state === "approval-requested") return "needs your approval";
  if (p.state === "output-denied") return "denied";
  if (toolBlocked(p)) return "blocked for safety";
  if (toolNotDone(p)) return "not done";
  if (toolFailed(p)) return "failed";
  return "";
}

/** What a call asks for, one line per field, for the approval card: no JSON unless a value needs it. */
export function toolFields(p: ToolPart): { name: string; value: string }[] {
  if (typeof p.input !== "object" || !p.input) return [];
  return Object.entries(p.input)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => {
      const words = k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
      return { name: words === "url" ? "Address" : words.charAt(0).toUpperCase() + words.slice(1), value: typeof v === "string" ? v : typeof v === "boolean" ? (v ? "Yes" : "No") : JSON.stringify(v, null, 2) };
    });
}

interface BrowserOutput { status?: string; error?: string; result?: { type?: string; mediaType?: string; data?: string } }

/** A screenshot the model returned from the browser tool, as a data: URL (PNG or JPEG only). */
export function browserShot(p: ToolPart): string | null {
  if (toolName(p) !== "browser") return null;
  const r = (p.output as BrowserOutput | undefined)?.result;
  if (r?.type !== "browser_screenshot" || !r.data || !/^image\/(png|jpeg)$/.test(r.mediaType ?? "")) return null;
  return `data:${r.mediaType};base64,${r.data}`;
}

/** A picture generate_image saved: where to show it and where to download it. */
export function madeImage(userId: string, p: ToolPart): { view: string; download: string; name: string; sentTo?: string; sendError?: string } | null {
  if (toolName(p) !== "generate_image" || p.state !== "output-available") return null;
  const o = p.output as { path?: string; sentTo?: string; sendError?: string } | undefined;
  if (!o?.path?.startsWith("/workspace/images/")) return null;
  const base = `/agents/hub/${encodeURIComponent(userId)}/files?path=${encodeURIComponent(o.path)}`;
  return { view: `${base}&view=1`, download: base, name: o.path.split("/").pop() ?? "image", sentTo: o.sentTo, sendError: o.sendError };
}

export function browserError(p: ToolPart): string {
  const o = p.output as BrowserOutput | undefined;
  return toolName(p) === "browser" && o?.status === "error" ? (o.error ?? "failed").slice(0, 300) : "";
}

export const toolDetail = (p: ToolPart) => {
  if (toolName(p) === "browser") return (p.input as { code?: string } | undefined)?.code ?? "";
  if (toolName(p) === "set_context") return (p.input as { content?: string } | undefined)?.content ?? "";
  if (toolName(p) === "run_code") {
    // The code, then what it returned and printed.
    const code = (p.input as { code?: string } | undefined)?.code ?? "";
    const out = p.output as { result?: unknown; logs?: string[] } | undefined;
    if (!out) return code;
    const logs = out.logs?.length ? `\n\n// printed:\n${out.logs.join("\n")}` : "";
    return `${code}\n\n// result:\n${JSON.stringify(out.result, null, 2)}${logs}`;
  }
  if (toolName(p) === "generate_image") return (p.input as { prompt?: string } | undefined)?.prompt ?? "";
  if (toolName(p) === "delegate") {
    // The task it was given, then its answer.
    const task = (p.input as { task?: string } | undefined)?.task ?? "";
    return typeof p.output === "string" ? `${task}\n\n— Answer —\n${p.output}` : task;
  }
  return p.input ? JSON.stringify(p.input, null, 2) : "";
};
