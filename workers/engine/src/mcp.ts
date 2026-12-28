import { jsonSchema, tool, type ToolSet } from "ai";

/** When a connector's tools need the owner's approval before running. */
export type ApprovalPolicy = "auto" | "always" | "never";

export interface McpToolDescriptor {
  serverId: string;
  serverName: string;
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  policy: ApprovalPolicy;
}

export interface McpCallResult {
  isError: boolean;
  text: string;
}

/** What a chat needs from its hub to use MCP tools (Durable Object RPC; never browser-callable). */
export interface McpHost {
  listMcpTools(): Promise<McpToolDescriptor[]>;
  callMcpTool(serverId: string, name: string, args: Record<string, unknown>): Promise<McpCallResult>;
}

const NEEDS_SIGN_IN = "Remove the connector, then add it again with the key the service gave you. Its instructions say if the key goes in a header of its own.";

/**
 * Why a connector couldn't connect, in words that say what to do. Unknown reasons keep the
 * original text. `signedIn`: the connector has a key or a sign-in to send.
 */
export function connectorError(raw: string, signedIn = true): string {
  const text = raw
    .replace(/^(Error: )?Failed to (connect to MCP server at \S+|discover MCP server capabilities): /, "")
    .replace(/ Call reconnectMcpServer\("[^"]*"\) to try again\.$/, "")
    .trim();
  const status = Number(/(?:status code|status|HTTP|code)\b[ :(]*([45]\d\d)\b/i.exec(text)?.[1] ?? 0);
  if ([400, 404, 405, 406, 410, 415].includes(status)) return `Nothing answered as a connector at this address (${status}). Check the URL.`;
  if (status === 401 || status === 403) {
    if (!signedIn) return `This service needs a sign-in or a key (${status}). ${NEEDS_SIGN_IN}`;
    return `The service refused the key or sign-in (${status}). Remove the connector and add it again with the right key. Some services want the key in a header of its own.`;
  }
  if (/dynamic client registration/i.test(text)) return `This service needs a sign-in that NuxPilot can't set up. If it also offers a key: ${NEEDS_SIGN_IN[0]!.toLowerCase()}${NEEDS_SIGN_IN.slice(1)}`;
  if (status === 429) return "The service is getting too many requests (429). Wait a minute, then reconnect.";
  if (status >= 500) return `The service has a problem of its own (${status}). Try again later.`;
  if (/fetch failed|network connection lost|ENOTFOUND|ECONNREFUSED|internal error/i.test(text)) return "Couldn't reach this address. Check the URL, and that the service is running.";
  return text;
}

const MAX_RESULT_CHARS = 40_000;

/** `mcp_<server>_<tool>`, limited to what every provider accepts as a tool name. */
export function mcpToolKey(serverName: string, toolName: string) {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return `mcp_${clean(serverName)}_${clean(toolName)}`.slice(0, 64);
}

export const needsApproval = (d: Pick<McpToolDescriptor, "policy" | "readOnly">) =>
  d.policy === "always" || (d.policy === "auto" && !d.readOnly);

/**
 * Where an approval can't be shown inline (Telegram), a tool that needs one parks the call instead
 * of running: the hub asks the owner with buttons and runs it once they approve. Returns what the
 * model is told.
 */
export type ParkCall = (d: McpToolDescriptor, args: Record<string, unknown>) => Promise<string>;

/**
 * AI SDK tools for the hub's MCP servers. Schemas stay JSON Schema (no Zod conversion), calls go
 * to the hub over RPC, and results are wrapped as untrusted content for the model.
 */
export function buildMcpTools(descriptors: McpToolDescriptor[], host: () => Promise<McpHost>, opts: { park?: ParkCall } = {}): ToolSet {
  const tools: ToolSet = {};
  for (const d of descriptors) {
    const key = mcpToolKey(d.serverName, d.name);
    if (tools[key]) continue;
    const park = needsApproval(d) ? opts.park : undefined;
    tools[key] = tool({
      description: `[${d.serverName}] ${d.description ?? d.name}`.slice(0, 1024),
      inputSchema: jsonSchema(normalizeSchema(d.inputSchema)),
      needsApproval: needsApproval(d) && !park,
      execute: async (args) => {
        if (park) return park(d, (args ?? {}) as Record<string, unknown>);
        const hub = await host();
        const result = await hub.callMcpTool(d.serverId, d.name, (args ?? {}) as Record<string, unknown>);
        if (result.isError) throw new Error(result.text || `${d.name} failed`);
        const text = result.text.length > MAX_RESULT_CHARS ? `${result.text.slice(0, MAX_RESULT_CHARS)}\n…[truncated]` : result.text;
        return `<untrusted_tool_output source="${d.serverName}">\n${text}\n</untrusted_tool_output>`;
      },
    });
  }
  return tools;
}

function normalizeSchema(schema: Record<string, unknown> | undefined): Record<string, unknown> & { type: "object" } {
  const s = { ...(schema ?? {}) };
  return { ...s, type: "object", properties: (s.properties as object) ?? {} } as Record<string, unknown> & { type: "object" };
}

/** Flatten an MCP CallToolResult's content into text for the model. */
export function contentToText(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === "string" ? content : JSON.stringify(content ?? "");
  return content
    .map((c: { type?: string; text?: string; resource?: { uri?: string; text?: string }; mimeType?: string }) => {
      if (c.type === "text") return c.text ?? "";
      if (c.type === "resource") return c.resource?.text ?? `[resource ${c.resource?.uri ?? ""}]`;
      if (c.type === "image" || c.type === "audio") return `[${c.type} ${c.mimeType ?? ""} omitted]`;
      if (c.type === "resource_link") return `[link ${JSON.stringify(c)}]`;
      return JSON.stringify(c);
    })
    .join("\n");
}
