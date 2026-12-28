// Smoke test for connectors (MCP) and tool approvals.
// Usage: node scripts/smoke-mcp.mjs <origin> <email> <password> [mcpUrl]
// Adds a public read-only MCP server, has a fresh chat call one of its tools with the policy set
// to "always ask", approves the call over the chat protocol, waits for the answer, then cleans up.
import { AgentClient } from "agents/client";
import { WebSocketChatTransport } from "agents/chat/transport";
import WebSocket from "ws";

const [origin = "http://localhost:8788", email, password, mcpUrl = "https://docs.mcp.cloudflare.com/mcp"] = process.argv.slice(2);
if (!email || !password) throw new Error("usage: smoke-mcp.mjs <origin> <email> <password> [mcpUrl]");
const url = new URL(origin);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const res = await fetch(`${origin}/api/auth/sign-in/email`, {
  method: "POST",
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify({ email, password }),
});
if (!res.ok) throw new Error(`sign-in failed: ${res.status}`);
const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const { user } = await (await fetch(`${origin}/api/me`, { headers: { cookie } })).json();

class CookieWS extends WebSocket {
  constructor(u, p) {
    super(u, p, { headers: { cookie, origin } });
  }
}
const common = { host: url.host, protocol: url.protocol === "https:" ? "wss" : "ws", WebSocket: CookieWS, maxRetries: 0 };
const opened = (c) =>
  new Promise((resolve, reject) => {
    c.addEventListener("open", resolve);
    setTimeout(() => reject(new Error("open timeout")), 15_000);
  });

const hub = new AgentClient({ agent: "Hub", name: user.id, ...common });
await opened(hub);

const out = {};
const added = await hub.call("addServer", [{ name: "CF Docs", url: mcpUrl }]);
out.added = added.state;
let servers = await hub.call("listServers", []);
for (let i = 0; i < 20 && servers.find((s) => s.id === added.id)?.state !== "ready"; i++) {
  await sleep(500);
  servers = await hub.call("listServers", []);
}
const server = servers.find((s) => s.id === added.id);
out.server = { state: server?.state, tools: server?.tools.map((t) => `${t.name}${t.readOnly ? " (ro)" : ""}`) };
await hub.call("setServerPolicy", [added.id, "always"]);

const chatMeta = await hub.call("createChat", [{ title: "MCP smoke" }]);
const chat = new AgentClient({ agent: "Hub", basePath: `agents/hub/${user.id}/sub/chat/${chatMeta.id}`, ...common });
let transcript = null;
chat.addEventListener("message", (e) => {
  try {
    const d = JSON.parse(e.data);
    if (d.type === "cf_agent_chat_messages") transcript = d.messages;
  } catch {}
});
await opened(chat);

const transport = new WebSocketChatTransport({ agent: chat });
const stream = await transport.sendMessages({
  chatId: `chat:${chatMeta.id}`,
  trigger: "submit-message",
  abortSignal: undefined,
  messages: [
    {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "Use the CF Docs connector to search the Cloudflare docs for 'Durable Objects alarms' and summarise in two sentences." }],
    },
  ],
});
const chunkTypes = new Set();
let approval = null;
for await (const chunk of stream) {
  chunkTypes.add(chunk.type);
  if (chunk.type === "tool-approval-request") approval = chunk;
}
out.firstStream = [...chunkTypes];
out.approvalRequested = Boolean(approval);

if (approval) {
  chat.send(
    JSON.stringify({ type: "cf_agent_tool_approval", toolCallId: approval.toolCallId, approved: true, approvalId: approval.approvalId, autoContinue: true }),
  );
  // The continuation streams to the chat; wait for a final transcript with text after the tool.
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    const last = transcript?.at(-1);
    const parts = last?.parts ?? [];
    const toolDone = parts.some((p) => String(p.type).startsWith("tool-mcp_") && p.state === "output-available");
    const textAfter = parts.filter((p) => p.type === "text").map((p) => p.text).join("").trim();
    if (toolDone && textAfter) {
      out.answer = textAfter.slice(0, 300);
      break;
    }
  }
}

await hub.call("deleteChat", [chatMeta.id]);
await hub.call("removeServer", [added.id]);
out.removed = !(await hub.call("listServers", [])).some((s) => s.id === added.id);
chat.close();
hub.close();

console.log(JSON.stringify(out, null, 2));
const pass = out.server?.state === "ready" && out.approvalRequested && Boolean(out.answer) && out.removed;
console.log(pass ? "PASS" : "FAIL");
process.exit(pass ? 0 : 1);
