import { env, SELF } from "cloudflare:test";
import { createDb, schema, setToolRules } from "@nuxpilot/db";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

// Other apps: the MCP server and the OpenAI-compatible API, as the web Worker forwards them.
const OWNER = "owner-api";
const db = () => createDb(env.DB);
const keyHeader = (scopes: string[]) => JSON.stringify({ id: "k1", userId: OWNER, name: "Test app", scopes });

async function rpc(method: string, params: Record<string, unknown> = {}, scopes = ["chat", "read", "write"], id: number | null = 1) {
  const res = await SELF.fetch("http://engine/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", "x-nuxpilot-key": keyHeader(scopes) },
    body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }),
  });
  return res;
}
const call = async (name: string, args: Record<string, unknown>, scopes?: string[]) => {
  const body = (await (await rpc("tools/call", { name, arguments: args }, scopes)).json()) as { result: { content: { text: string }[]; isError?: boolean } };
  return { text: body.result.content[0]!.text, isError: Boolean(body.result.isError) };
};

beforeAll(async () => {
  await db().insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
});

describe("MCP server", () => {
  it("refuses requests without a key from the web Worker", async () => {
    expect((await SELF.fetch("http://engine/mcp", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await SELF.fetch("http://engine/v1/models")).status).toBe(401);
  });

  it("introduces itself, answers notifications with 202, and offers no GET stream", async () => {
    const init = (await (await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })).json()) as {
      result: { protocolVersion: string; serverInfo: { name: string }; capabilities: { tools: unknown } };
    };
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.serverInfo.name).toBe("nuxpilot");
    expect(init.result.capabilities.tools).toBeTruthy();
    const unknownVersion = (await (await rpc("initialize", { protocolVersion: "1999-01-01" })).json()) as { result: { protocolVersion: string } };
    expect(unknownVersion.result.protocolVersion).toBe("2025-11-25");
    expect((await rpc("notifications/initialized", {}, undefined, null)).status).toBe(202);
    expect((await SELF.fetch("http://engine/mcp", { headers: { "x-nuxpilot-key": keyHeader(["read"]) } })).status).toBe(405);
    const missing = (await (await rpc("nope/nope")).json()) as { error: { code: number } };
    expect(missing.error.code).toBe(-32601);
  });

  it("lists only the tools the key may use, minus tools the owner turned off", async () => {
    const names = async (scopes: string[]) =>
      ((await (await rpc("tools/list", {}, scopes)).json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(await names(["chat"])).toEqual(["ask"]);
    expect(await names(["read"])).toEqual(["search_chats", "read_chat", "search_files", "list_files", "read_file", "read_memory", "list_tasks"]);
    await setToolRules(db(), OWNER, { write: "deny", search_chats: "ask" });
    const all = await names(["chat", "read", "write"]);
    expect(all).not.toContain("write_file");
    expect(all).not.toContain("search_chats");
    expect(all).toContain("remember");
    expect((await call("write_file", { path: "/workspace/x.md", content: "x" })).isError).toBe(true);
    await setToolRules(db(), OWNER, {});
    // A read-only key can't write, whatever it asks for.
    expect((await call("remember", { fact: "Likes tea" }, ["read"])).text).toMatch(/no tool "remember"/);
  });

  it("remembers facts, reads memory, writes and reads files, and schedules", async () => {
    expect((await call("remember", { fact: "Prefers short answers" })).text).toBe("Remembered: Prefers short answers");
    expect((await call("remember", { fact: "Prefers short answers" })).text).toBe("Already in memory.");
    const row = await db().query.memoryBlocks.findFirst({ where: and(eq(schema.memoryBlocks.userId, OWNER), eq(schema.memoryBlocks.label, "memory")) });
    expect(row?.content).toBe("- Prefers short answers");
    expect((await call("read_memory", {})).text).toMatch(/About the owner\n- Prefers short answers/);

    expect((await call("write_file", { path: "/workspace/notes/from-app.md", content: "# Hello" })).text).toBe("Saved /workspace/notes/from-app.md.");
    expect((await call("read_file", { path: "/workspace/notes/from-app.md" })).text).toBe("# Hello");
    expect((await call("list_files", { folder: "/workspace/notes" })).text).toMatch(/from-app\.md/);
    const outside = await call("write_file", { path: "/etc/passwd", content: "x" });
    expect(outside.isError).toBe(true);

    expect((await call("schedule", { title: "Tea", kind: "reminder", text: "Make tea", at: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 16) })).text).toMatch(/^Scheduled \[.+\] "Tea" \(once\)/);
    expect((await call("list_tasks", {})).text).toMatch(/Tea/);
    expect((await call("schedule", { title: "Bad", kind: "nap", text: "x" })).text).toMatch(/must be one of reminder, task/);

    const audit = await db().query.auditLog.findMany({ where: eq(schema.auditLog.actor, "key:k1") });
    expect(audit.some((a) => a.action === "api.mcp" && a.target === "remember")).toBe(true);
  });

  it("answers ask in words even when no model is set up, and streams when the app accepts it", async () => {
    // No model in tests: the turn fails, and the app gets a sentence back as a tool error.
    const r = await call("ask", { message: "Hello" }, ["chat"]);
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/failed/);

    const res = await SELF.fetch("http://engine/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-nuxpilot-key": keyHeader(["read"]) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "read_memory", arguments: {} } }),
    });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const text = await res.text();
    const data = JSON.parse(text.split("\n").find((l) => l.startsWith("data: "))!.slice(6)) as { id: number; result: { content: { text: string }[] } };
    expect(data.id).toBe(7);
    expect(data.result.content[0]!.text).toMatch(/About the owner/);
  });
});

describe("OpenAI-compatible API", () => {
  const post = (body: unknown, scopes = ["chat"]) =>
    SELF.fetch("http://engine/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", "x-nuxpilot-key": keyHeader(scopes) }, body: JSON.stringify(body) });

  it("lists the pilot model, and needs the chat permission", async () => {
    const models = (await (await SELF.fetch("http://engine/v1/models", { headers: { "x-nuxpilot-key": keyHeader(["chat"]) } })).json()) as { data: { id: string }[] };
    expect(models.data.map((m) => m.id)).toEqual(["pilot"]);
    expect((await SELF.fetch("http://engine/v1/models", { headers: { "x-nuxpilot-key": keyHeader(["read"]) } })).status).toBe(403);
    expect((await post({ model: "pilot", messages: [{ role: "user", content: "hi" }] }, ["read"])).status).toBe(403);
  });

  it("checks the request, and reports a failed turn as an OpenAI error", async () => {
    expect((await post({ model: "pilot", messages: [] })).status).toBe(400);
    expect((await post({ model: "pilot", messages: [{ role: "assistant", content: "hi" }] })).status).toBe(400);
    const res = await post({ model: "pilot", messages: [{ role: "user", content: "hi" }] });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/failed/);
  });

  it("streams as server-sent events ending in [DONE]", async () => {
    const res = await post({ model: "pilot", stream: true, messages: [{ role: "user", content: "hi" }] });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const text = await res.text();
    expect(text).toMatch(/"object":"chat\.completion\.chunk"/);
    expect(text.trim().endsWith("data: [DONE]")).toBe(true);
  });
});
