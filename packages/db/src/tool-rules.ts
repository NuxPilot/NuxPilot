import { eq } from "drizzle-orm";
import type { Database } from "./index";
import * as schema from "./schema";

/**
 * Per-tool rules the owner sets in Settings → Tools. "allow" is the default and is not stored.
 * "ask": the web chat shows the call and waits for Approve (the same card connector approvals
 * use); where nobody can approve (messaging apps, scheduled tasks, helpers) the tool is off.
 * "deny": the assistant can't use the tool at all.
 * Connector (mcp_) tools keep their own setting on the Connectors page.
 */
export const TOOL_RULES = ["allow", "ask", "deny"] as const;
export type ToolRule = (typeof TOOL_RULES)[number];
export type ToolRules = Record<string, Exclude<ToolRule, "allow">>;

export interface ToolInfo {
  name: string;
  label: string;
  group: "Web" | "Files" | "Memory and chats" | "Doing things" | "Skills" | "Tasks";
  hint: string;
}

/** Every built-in tool the owner can set a rule for, in the order Settings shows them. */
export const TOOL_CATALOG: readonly ToolInfo[] = [
  { name: "web_search", label: "Search the web", group: "Web", hint: "Looks things up online." },
  { name: "web_fetch", label: "Read web pages", group: "Web", hint: "Opens a link and reads the page." },
  { name: "browser", label: "Use the browser", group: "Web", hint: "Clicks around websites in a real browser." },
  { name: "research", label: "Deep research", group: "Web", hint: "Starts a long research job that writes a report." },
  { name: "read", label: "Read files", group: "Files", hint: "Reads files in your workspace." },
  { name: "open_file", label: "Open documents", group: "Files", hint: "Reads PDFs, Office documents and pictures." },
  { name: "search_files", label: "Search files", group: "Files", hint: "Finds files by words and meaning." },
  { name: "ls", label: "List folders", group: "Files", hint: "Lists what is in a folder." },
  { name: "find", label: "Find files by name", group: "Files", hint: "Finds files whose names match." },
  { name: "grep", label: "Search inside files", group: "Files", hint: "Finds exact text inside files." },
  { name: "write", label: "Write files", group: "Files", hint: "Creates or replaces files." },
  { name: "edit", label: "Edit files", group: "Files", hint: "Changes part of a file." },
  { name: "delete", label: "Delete files", group: "Files", hint: "Removes files. There is no undo." },
  { name: "set_context", label: "Update memory", group: "Memory and chats", hint: "Saves what it learns about you, and its own notes." },
  { name: "search_chats", label: "Search past chats", group: "Memory and chats", hint: "Looks through earlier conversations." },
  { name: "read_chat", label: "Read past chats", group: "Memory and chats", hint: "Reads part of an earlier conversation." },
  { name: "run_code", label: "Run code", group: "Doing things", hint: "Runs JavaScript in a sealed sandbox." },
  { name: "delegate", label: "Use helpers", group: "Doing things", hint: "Hands pieces of work to helpers that run side by side." },
  { name: "generate_image", label: "Make pictures", group: "Doing things", hint: "Draws an image from a description." },
  { name: "activate_skill", label: "Use skills", group: "Skills", hint: "Loads one of your approved skills." },
  { name: "read_skill_resource", label: "Read skill files", group: "Skills", hint: "Reads a skill's reference files." },
  { name: "run_skill_script", label: "Run skill scripts", group: "Skills", hint: "Runs an approved skill's code." },
  { name: "propose_skill", label: "Write skills", group: "Skills", hint: "Writes a new skill for you to approve." },
  { name: "learn_skill", label: "Learn skills", group: "Skills", hint: "Turns a web page, PDF or GitHub repo into a skill for you to approve." },
  { name: "schedule_task", label: "Schedule tasks", group: "Tasks", hint: "Sets reminders and tasks for later." },
  { name: "list_tasks", label: "List tasks", group: "Tasks", hint: "Shows your scheduled tasks." },
  { name: "cancel_task", label: "Cancel tasks", group: "Tasks", hint: "Deletes a scheduled task." },
];

const KNOWN = new Set(TOOL_CATALOG.map((t) => t.name));

/** Settings key holding one owner's tool rules. */
export const toolRulesKey = (userId: string) => `tool_rules:${userId}`;

/** Only known tools and "ask" / "deny" survive; anything else means allow. */
export function cleanToolRules(raw: unknown): ToolRules {
  const out: ToolRules = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [name, rule] of Object.entries(raw as Record<string, unknown>)) {
    if (KNOWN.has(name) && (rule === "ask" || rule === "deny")) out[name] = rule;
  }
  return out;
}

/** Throws when the rules can't be read: guessing "allow" would switch denied tools back on. */
export async function getToolRules(db: Database, userId: string): Promise<ToolRules> {
  const row = await db.query.settings.findFirst({ where: eq(schema.settings.key, toolRulesKey(userId)) });
  if (!row) return {};
  return cleanToolRules(JSON.parse(row.valueJson));
}

export async function setToolRules(db: Database, userId: string, rules: ToolRules): Promise<ToolRules> {
  const clean = cleanToolRules(rules);
  const values = { valueJson: JSON.stringify(clean), updatedAt: new Date() };
  await db.insert(schema.settings).values({ key: toolRulesKey(userId), ...values }).onConflictDoUpdate({ target: schema.settings.key, set: values });
  return clean;
}

/**
 * What a turn does with each tool. `canAsk`: someone can press Approve (the web chat). Returns the
 * tools to leave out and the tools that must wait for approval.
 */
export function planToolRules(rules: ToolRules, toolNames: Iterable<string>, canAsk: boolean): { off: string[]; ask: string[] } {
  const off: string[] = [];
  const ask: string[] = [];
  for (const name of toolNames) {
    const rule = rules[name];
    if (rule === "deny" || (rule === "ask" && !canAsk)) off.push(name);
    else if (rule === "ask") ask.push(name);
  }
  return { off, ask };
}
