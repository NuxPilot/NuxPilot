// Dev helper: sign in like the browser and call one of the hub's callables, printing the result.
// Usage: node scripts/hub-call.mjs <origin> <email> <password> <method> [json-args-array]
// Example: node scripts/hub-call.mjs http://localhost:8788 me@x.test pw indexStats
import { AgentClient } from "agents/client";
import WebSocket from "ws";

const [origin, email, password, method, args = "[]"] = process.argv.slice(2);
if (!origin || !email || !password || !method) throw new Error("usage: hub-call.mjs <origin> <email> <password> <method> [json-args]");
const url = new URL(origin);

const res = await fetch(`${origin}/api/auth/sign-in/email`, {
  method: "POST",
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify({ email, password }),
});
if (!res.ok) throw new Error(`sign-in failed: ${res.status}`);
const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const me = await (await fetch(`${origin}/api/me`, { headers: { cookie } })).json();

class CookieWS extends WebSocket {
  constructor(u, p) {
    super(u, p, { headers: { cookie, origin } });
  }
}

const hub = new AgentClient({
  agent: "Hub",
  name: me.user.id,
  host: url.host,
  protocol: url.protocol === "https:" ? "wss" : "ws",
  WebSocket: CookieWS,
  maxRetries: 0,
});
await new Promise((resolve, reject) => {
  hub.addEventListener("open", resolve);
  hub.addEventListener("error", () => reject(new Error("hub socket failed")));
});
try {
  console.log(JSON.stringify(await hub.call(method, JSON.parse(args)), null, 2));
} finally {
  hub.close();
}
