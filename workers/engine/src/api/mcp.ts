import type { AccessScope, ToolRules } from "@nuxpilot/db";

/**
 * NuxPilot as an MCP server (Streamable HTTP, stateless): other AI apps (Claude, ChatGPT,
 * Cursor, VS Code...) can ask the assistant things and read or add to what it knows.
 *
 * Kept small on purpose: plain JSON-RPC over POST, answered as JSON, or as an SSE stream for a
 * tool call when the app accepts one (so a long `ask` can send keep-alives). No sessions, no
 * server-to-client requests. The SDK's server package would add startup time for nothing here.
 */

export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

export interface McpToolDef {
  name: string;
  title: string;
  description: string;
  scope: AccessScope;
  /** The built-in tool whose rule (Settings → Tools) also governs this one. */
  rule: string;
  readOnly: boolean;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
}

const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: "string", description, ...extra });
const limit = { type: "integer", minimum: 1, maximum: 20, description: "Maximum results (default 8)" };

export function mcpToolDefs(assistant: string): McpToolDef[] {
  return [
    {
      name: "ask",
      title: `Ask ${assistant}`,
      description:
        `Ask ${assistant}, the owner's personal assistant, to answer or do something. ${assistant} knows the owner (memory), ` +
        "can search the web, read their files and past chats, use their skills and connected apps, and run code. " +
        "It can take a minute or more. Each call starts fresh: include any context it needs.",
      scope: "chat",
      rule: "",
      readOnly: false,
      inputSchema: { type: "object", properties: { message: str("What to ask or ask for", { minLength: 1, maxLength: 20000 }) }, required: ["message"] },
    },
    {
      name: "search_chats",
      title: "Search past chats",
      description: `Search the owner's past conversations with ${assistant} by words and by meaning. Returns matches with chat_id and message_id for read_chat.`,
      scope: "read",
      rule: "search_chats",
      readOnly: true,
      inputSchema: { type: "object", properties: { query: str("Words to search for", { minLength: 1 }), limit }, required: ["query"] },
    },
    {
      name: "read_chat",
      title: "Read a past chat",
      description: "Read part of a past conversation found with search_chats: the messages around message_id, or its end.",
      scope: "read",
      rule: "read_chat",
      readOnly: true,
      inputSchema: { type: "object", properties: { chat_id: str("From search_chats"), message_id: str("From search_chats; leave out for the end") }, required: ["chat_id"] },
    },
    {
      name: "search_files",
      title: "Search files",
      description: "Search the owner's workspace files (notes, uploads, PDFs, reports) by words and by meaning. Returns paths and snippets.",
      scope: "read",
      rule: "search_files",
      readOnly: true,
      inputSchema: { type: "object", properties: { query: str("Words to search for", { minLength: 1 }), limit }, required: ["query"] },
    },
    {
      name: "list_files",
      title: "List a folder",
      description: "List a folder in the owner's workspace. Paths start with /workspace.",
      scope: "read",
      rule: "ls",
      readOnly: true,
      inputSchema: { type: "object", properties: { folder: str("Folder path, default /workspace") } },
    },
    {
      name: "read_file",
      title: "Read a file",
      description: "Read a workspace file as text. PDFs and Office documents come back as their text.",
      scope: "read",
      rule: "read",
      readOnly: true,
      inputSchema: { type: "object", properties: { path: str("e.g. /workspace/notes/plan.md") }, required: ["path"] },
    },
    {
      name: "read_memory",
      title: "Read memory",
      description: `What ${assistant} remembers about the owner ("About you"), and ${assistant}'s own working notes.`,
      scope: "read",
      rule: "",
      readOnly: true,
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "list_tasks",
      title: "List scheduled tasks",
      description: "The owner's scheduled reminders and tasks with their next run times.",
      scope: "read",
      rule: "list_tasks",
      readOnly: true,
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "remember",
      title: "Remember something",
      description: `Add a fact about the owner to ${assistant}'s memory ("About you"), e.g. a preference or a decision. One short sentence. The owner can see and undo every change.`,
      scope: "write",
      rule: "set_context",
      readOnly: false,
      inputSchema: { type: "object", properties: { fact: str("One short sentence", { minLength: 3, maxLength: 500 }) }, required: ["fact"] },
    },
    {
      name: "write_file",
      title: "Write a file",
      description: "Create or replace a text file in the owner's workspace (under /workspace).",
      scope: "write",
      rule: "write",
      readOnly: false,
      inputSchema: {
        type: "object",
        properties: { path: str("e.g. /workspace/notes/meeting.md"), content: str("The whole file", { maxLength: 500000 }) },
        required: ["path", "content"],
      },
    },
    {
      name: "schedule",
      title: "Schedule a reminder or task",
      description:
        `Schedule something for later. kind 'reminder' sends text as it is; kind 'task' is instructions ${assistant} carries out at that time ` +
        "and sends the result. Give repeat OR at. Times are in the owner's timezone.",
      scope: "write",
      rule: "schedule_task",
      readOnly: false,
      inputSchema: {
        type: "object",
        properties: {
          title: str("Short name", { maxLength: 80 }),
          kind: { type: "string", enum: ["reminder", "task"] },
          text: str("The reminder's words, or the task's instructions", { maxLength: 4000 }),
          repeat: str("'every day at 08:00', 'every weekday at 09:00', 'every week on monday at 10:00', 'every 2 hours'"),
          at: str("One-off local time 'YYYY-MM-DDTHH:MM'"),
        },
        required: ["title", "kind", "text"],
      },
    },
  ];
}

/** The tools this key may see: its scopes, minus tools the owner set to Ask first or Off. */
export function toolsFor(assistant: string, scopes: readonly AccessScope[], rules: ToolRules): McpToolDef[] {
  const tools = mcpToolDefs(assistant).filter((t) => scopes.includes(t.scope) && !(t.rule && rules[t.rule]));
  // A task runs later as the assistant itself, with its web, files and skills: that is chatting.
  return scopes.includes("chat") ? tools : tools.map((t) => (t.name === "schedule" ? remindersOnly(t) : t));
}

const remindersOnly = (t: McpToolDef): McpToolDef => ({
  ...t,
  title: "Schedule a reminder",
  description: "Schedule a reminder for later: its text is sent as it is. Give repeat OR at. Times are in the owner's timezone. (Scheduling a task needs a key that may also chat.)",
  inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, kind: { type: "string", enum: ["reminder"] }, text: str("The reminder's words", { maxLength: 4000 }) } },
});

export function listedTool(t: McpToolDef) {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: t.name === "write_file", openWorldHint: t.name === "ask" },
  };
}

export type JsonRpcId = string | number | null;
export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export const rpcResult = (id: JsonRpcId, result: unknown) => ({ jsonrpc: "2.0" as const, id, result });
export const rpcError = (id: JsonRpcId, code: number, message: string) => ({ jsonrpc: "2.0" as const, id, error: { code, message } });

export function negotiateVersion(asked: unknown): string {
  return typeof asked === "string" && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
}

export function isRpcRequest(x: unknown): x is JsonRpcRequest {
  return Boolean(x) && typeof x === "object" && (x as JsonRpcRequest).jsonrpc === "2.0" && typeof (x as JsonRpcRequest).method === "string";
}

/** Check a call's arguments against the few shapes our schemas use. Returns an error or null. */
export function checkArgs(t: McpToolDef, args: Record<string, unknown>): string | null {
  for (const name of t.inputSchema.required ?? []) {
    if (args[name] === undefined || args[name] === null || args[name] === "") return `"${name}" is required.`;
  }
  for (const [name, value] of Object.entries(args)) {
    const spec = t.inputSchema.properties[name] as { type?: string; enum?: string[]; maxLength?: number } | undefined;
    if (!spec || value === undefined || value === null) continue;
    if (spec.type === "string" && typeof value !== "string") return `"${name}" must be text.`;
    if (spec.type === "integer" && !Number.isInteger(value)) return `"${name}" must be a whole number.`;
    if (spec.enum && !spec.enum.includes(value as string)) return `"${name}" must be one of ${spec.enum.join(", ")}.`;
    if (spec.maxLength && typeof value === "string" && value.length > spec.maxLength) return `"${name}" is too long.`;
  }
  return null;
}
