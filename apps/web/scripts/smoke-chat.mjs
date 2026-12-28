// Smoke test: sign in like the browser, then exercise the hub and chats over the Nuxt → engine
// WebSocket proxy.
// Usage: node scripts/smoke-chat.mjs <origin> <email> <password> [prompt]
// Checks: no-cookie socket refused, another user's hub refused, unknown chat refused, hub state
// lists the main chat, main chat streams a reply, create → chat → model-written title → delete works.
import { AgentClient } from "agents/client";
import { WebSocketChatTransport } from "agents/chat/transport";
import WebSocket from "ws";

const [origin = "http://localhost:8788", email, password, prompt = "Reply with exactly: proxied pong"] = process.argv.slice(2);
if (!email || !password) throw new Error("usage: smoke-chat.mjs <origin> <email> <password> [prompt]");
const url = new URL(origin);

async function signIn() {
  const res = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`sign-in failed: ${res.status}`);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const me = await (await fetch(`${origin}/api/me`, { headers: { cookie } })).json();
  return { cookie, userId: me.user.id };
}

function socketClass(cookie) {
  // `ws` lets Node send the session cookie, as a browser would on a same-origin socket.
  return class CookieWS extends WebSocket {
    constructor(u, p) {
      super(u, p, { headers: cookie ? { cookie, origin } : { origin } });
    }
  };
}

const common = (cookie) => ({
  host: url.host,
  protocol: url.protocol === "https:" ? "wss" : "ws",
  WebSocket: socketClass(cookie),
  maxRetries: 0,
});

const hubClient = (userId, cookie, onStateUpdate) =>
  new AgentClient({ agent: "Hub", name: userId, onStateUpdate, ...common(cookie) });

const chatClient = (userId, chatId, cookie) =>
  new AgentClient({ agent: "Hub", basePath: `agents/hub/${userId}/sub/chat/${chatId}`, ...common(cookie) });

// A refused facet connection may open and then close at once with 4404, so a socket only counts
// as accepted if it is still open a moment later.
function opens(c) {
  return new Promise((resolve) => {
    c.addEventListener("open", () => setTimeout(() => resolve(c.readyState === 1), 1500));
    c.addEventListener("error", () => resolve(false));
    c.addEventListener("close", () => resolve(false));
    setTimeout(() => resolve(false), 10_000);
  }).finally(() => c.close());
}

async function ask(c, chatId, text) {
  await new Promise((resolve, reject) => {
    c.addEventListener("open", resolve);
    setTimeout(() => reject(new Error("open timeout")), 15_000);
  });
  const transport = new WebSocketChatTransport({ agent: c });
  const stream = await transport.sendMessages({
    chatId: `chat:${chatId}`,
    trigger: "submit-message",
    abortSignal: undefined,
    messages: [{ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] }],
  });
  let out = "";
  const tools = [];
  for await (const chunk of stream) {
    if (chunk.type === "text-delta") out += chunk.delta;
    if (chunk.type === "tool-input-available") tools.push(chunk.toolName);
    if (chunk.type === "error") out += `[error: ${chunk.errorText}]`;
  }
  c.close();
  return { text: out, tools };
}

const { cookie, userId } = await signIn();

let hubState = null;
const hub = hubClient(userId, cookie, (s) => (hubState = s));
await new Promise((resolve, reject) => {
  hub.addEventListener("open", resolve);
  setTimeout(() => reject(new Error("hub open timeout")), 15_000);
});
for (let i = 0; i < 50 && !hubState; i++) await new Promise((r) => setTimeout(r, 100));

const results = {
  noCookieRefused: !(await opens(hubClient(userId, null))),
  otherHubRefused: !(await opens(hubClient("someone-else", cookie))),
  unknownChatRefused: !(await opens(chatClient(userId, "does-not-exist", cookie))),
  hubListsMain: Boolean(hubState?.chats?.some((c) => c.id === "main" && c.main)),
  main: await ask(chatClient(userId, "main", cookie), "main", prompt),
};

const created = await hub.call("createChat", []);
const firstMessage = "In one short sentence: how often should I water an indoor basil plant?";
results.created = { id: created.id, reply: await ask(chatClient(userId, created.id, cookie), created.id, firstMessage) };
// The placeholder title is the first message; a model-written one replaces it shortly after.
const titleOf = () => hubState?.chats?.find((c) => c.id === created.id)?.title;
for (let i = 0; i < 60 && (!titleOf() || titleOf() === "New chat" || firstMessage.startsWith(titleOf().replace(/…$/, ""))); i++) {
  await new Promise((r) => setTimeout(r, 500));
}
results.modelTitle = titleOf();
await hub.call("deleteChat", [created.id]);
await new Promise((r) => setTimeout(r, 300));
results.deleted = !hubState?.chats?.some((c) => c.id === created.id);
hub.close();

console.log(JSON.stringify(results, null, 2));
const pass =
  results.noCookieRefused &&
  results.otherHubRefused &&
  results.unknownChatRefused &&
  results.hubListsMain &&
  results.main.text.length > 0 &&
  !results.main.text.includes("[error") &&
  results.created.reply.text.length > 0 &&
  results.modelTitle && !firstMessage.startsWith(results.modelTitle.replace(/…$/, "")) &&
  results.deleted;
console.log(pass ? "PASS" : "FAIL");
process.exit(pass ? 0 : 1);
