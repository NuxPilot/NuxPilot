import { MEMORY_BLOCK_CHARS } from "@nuxpilot/shared";
import { hasFact } from "../memory";
import { getAgentByName } from "agents";
import { and, eq } from "drizzle-orm";
import { type AccessScope, cleanScopes, createDb, getAssistantName, getToolRules, schema, writeAudit, writeMemoryBlock } from "@nuxpilot/db";
import { describeTasks } from "../tasks/store";
import { checkArgs, isRpcRequest, type JsonRpcRequest, listedTool, negotiateVersion, rpcError, rpcResult, toolsFor } from "./mcp";
import { chatTurns, completionChunk, completionResponse, modelList, openAiError, PILOT_MODEL, usageChunk } from "./openai";

/**
 * Requests from other apps: /mcp (MCP server) and /v1/* (OpenAI-compatible API). The web Worker
 * checked the bearer key and passes who it is in `x-nuxpilot-key` (the engine has no public
 * route, so the header can only come from there; the web Worker drops any copy a caller sends).
 */
export interface ApiKeyContext {
  id: string;
  userId: string;
  name: string;
  scopes: AccessScope[];
}

export const KEY_HEADER = "x-nuxpilot-key";

export function keyFromHeader(raw: string | null): ApiKeyContext | null {
  if (!raw) return null;
  try {
    const k = JSON.parse(raw) as Partial<ApiKeyContext>;
    if (typeof k.id !== "string" || typeof k.userId !== "string" || typeof k.name !== "string") return null;
    return { id: k.id, userId: k.userId, name: k.name.slice(0, 60), scopes: cleanScopes(k.scopes) };
  } catch {
    return null;
  }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const hubOf = (env: Env, key: ApiKeyContext) => getAgentByName(env.Hub, key.userId);

async function audit(env: Env, key: ApiKeyContext, action: string, target: string | null, detail: Record<string, unknown> = {}) {
  await writeAudit(createDb(env.DB), { userId: key.userId, actor: `key:${key.id}`, action, target, detail: { key: key.name, ...detail } })
    .catch((err) => console.warn("[api] audit", String(err)));
}

export async function handleApi(request: Request, env: Env, ctx: ExecutionContext, key: ApiKeyContext): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/mcp") return handleMcp(request, env, ctx, key);
  if (path === "/v1/models" && request.method === "GET") {
    if (!key.scopes.includes("chat")) return openAiError(403, "This key can't chat. Give it \"Chat\" on NuxPilot's API page.", "permission_denied");
    return json(modelList(await getAssistantName(createDb(env.DB), key.userId)));
  }
  if (path === "/v1/chat/completions" && request.method === "POST") return handleCompletion(request, env, ctx, key);
  return openAiError(404, `Not found: ${request.method} ${path}. NuxPilot offers GET /v1/models and POST /v1/chat/completions.`, "not_found");
}

// ---- OpenAI-compatible chat -------------------------------------------------------------------

async function handleCompletion(request: Request, env: Env, ctx: ExecutionContext, key: ApiKeyContext): Promise<Response> {
  if (!key.scopes.includes("chat")) return openAiError(403, "This key can't chat. Give it \"Chat\" on NuxPilot's API page.", "permission_denied");
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return openAiError(400, "The body must be JSON.", "invalid_request_error");
  }
  const parsed = chatTurns(body);
  if ("error" in parsed) return openAiError(400, parsed.error, "invalid_request_error");
  const hub = await hubOf(env, key);
  ctx.waitUntil(audit(env, key, "api.chat", PILOT_MODEL, { turns: parsed.turns.length }));
  const ask = hub.apiAsk(key.name, parsed.turns);

  if (!parsed.stream) {
    const r = await ask;
    if (!r.ok) return openAiError(r.busy ? 429 : 500, r.text, r.busy ? "rate_limit_exceeded" : "server_error");
    return json(completionResponse(r.text, r.usage));
  }

  // Streamed: the answer arrives whole at the end (the turn runs on the hub), with keep-alives
  // meanwhile so proxies and clients don't give up on a long turn.
  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "")}`;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const send = (s: string) => writer.write(enc.encode(s)).catch(() => {});
  ctx.waitUntil(
    (async () => {
      const beat = setInterval(() => void send(": keep-alive\n\n"), 15_000);
      try {
        void send(`data: ${JSON.stringify(completionChunk(id, { role: "assistant", content: "" }, null))}\n\n`);
        const r = await ask;
        clearInterval(beat);
        if (!r.ok) {
          await send(`data: ${JSON.stringify({ error: { message: r.text, type: r.busy ? "rate_limit_exceeded" : "server_error" } })}\n\n`);
        } else {
          await send(`data: ${JSON.stringify(completionChunk(id, { content: r.text }, null))}\n\n`);
          await send(`data: ${JSON.stringify(completionChunk(id, {}, "stop"))}\n\n`);
          if (parsed.includeUsage && r.usage) await send(`data: ${JSON.stringify(usageChunk(id, r.usage))}\n\n`);
        }
        await send("data: [DONE]\n\n");
      } finally {
        clearInterval(beat);
        await writer.close().catch(() => {});
      }
    })(),
  );
  return new Response(readable, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

// ---- MCP -----------------------------------------------------------------------------------------

async function handleMcp(request: Request, env: Env, ctx: ExecutionContext, key: ApiKeyContext): Promise<Response> {
  // No server-to-client stream and no sessions: GET and DELETE are not offered (the spec's 405).
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }
  const db = createDb(env.DB);
  const assistant = await getAssistantName(db, key.userId);
  const wantsStream = (request.headers.get("accept") ?? "").includes("text/event-stream");

  // Older clients may send a batch.
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => answerRpc(m, env, ctx, key, assistant)))).filter((r) => r !== null);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  if (!isRpcRequest(body)) return json(rpcError(null, -32600, "Invalid request"), 400);
  // A notification or a response from the client: nothing to answer.
  if (body.id === undefined) return new Response(null, { status: 202 });

  // A tool call can take a while (ask): stream it when the app accepts that, with progress
  // notifications (or SSE comments) as keep-alives, then the result.
  if (body.method === "tools/call" && wantsStream) {
    const progressToken = (body.params?._meta as { progressToken?: string | number } | undefined)?.progressToken;
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const enc = new TextEncoder();
    const send = (msg: unknown) => writer.write(enc.encode(`event: message\ndata: ${JSON.stringify(msg)}\n\n`)).catch(() => {});
    const req = body;
    ctx.waitUntil(
      (async () => {
        let n = 0;
        const beat = setInterval(() => {
          n += 1;
          if (progressToken !== undefined) void send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: n, message: `${assistant} is working…` } });
          else void writer.write(enc.encode(": keep-alive\n\n")).catch(() => {});
        }, 15_000);
        try {
          await send(await answerRpc(req, env, ctx, key, assistant));
        } finally {
          clearInterval(beat);
          await writer.close().catch(() => {});
        }
      })(),
    );
    return new Response(readable, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  }
  return json(await answerRpc(body, env, ctx, key, assistant));
}

async function answerRpc(msg: unknown, env: Env, ctx: ExecutionContext, key: ApiKeyContext, assistant: string) {
  if (!isRpcRequest(msg)) return rpcError(null, -32600, "Invalid request");
  if (msg.id === undefined) return null;
  const id = msg.id;
  const params = msg.params ?? {};
  switch (msg.method) {
    case "initialize":
      return rpcResult(id, {
        protocolVersion: negotiateVersion(params.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "nuxpilot", title: `NuxPilot (${assistant})`, version: "1" },
        instructions:
          `${assistant} is the owner's personal assistant. Use "ask" to have ${assistant} answer or do something with its own tools and memory; ` +
          "the other tools read or add to what it knows directly.",
      });
    case "ping":
      return rpcResult(id, {});
    case "tools/list": {
      const rules = await getToolRules(createDb(env.DB), key.userId);
      return rpcResult(id, { tools: toolsFor(assistant, key.scopes, rules).map(listedTool) });
    }
    case "tools/call":
      return rpcResult(id, await callTool(msg, env, ctx, key, assistant));
    case "resources/list":
      return rpcResult(id, { resources: [] });
    case "prompts/list":
      return rpcResult(id, { prompts: [] });
    default:
      return rpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}

const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

async function callTool(msg: JsonRpcRequest, env: Env, ctx: ExecutionContext, key: ApiKeyContext, assistant: string) {
  const name = String(msg.params?.name ?? "");
  const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
  const db = createDb(env.DB);
  const tool = toolsFor(assistant, key.scopes, await getToolRules(db, key.userId)).find((t) => t.name === name);
  if (!tool) return text(`There is no tool "${name}" for this key. Its tools depend on what the key may do, and on your Tools settings in NuxPilot.`, true);
  const bad = checkArgs(tool, args);
  if (bad) return text(bad, true);
  ctx.waitUntil(audit(env, key, "api.mcp", name));
  const hub = await hubOf(env, key);
  const s = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : "");
  const n = (k: string, d: number) => (Number.isInteger(args[k]) ? Math.min(Math.max(1, args[k] as number), 20) : d);
  try {
    switch (name) {
      case "ask": {
        const r = await hub.apiAsk(key.name, [{ role: "user", text: s("message") }]);
        return text(r.text, !r.ok);
      }
      case "search_chats": {
        const hits = await hub.searchChats(s("query"), n("limit", 8));
        if (!hits.length) return text(`No past conversations mention "${s("query")}".`);
        return text(
          hits
            .map((h, i) => `${i + 1}. "${h.title}" · ${h.day} · ${h.role === "user" ? "owner" : assistant}\n   ${h.snippet}\n   chat_id: ${h.chatId}, message_id: ${h.messageId}`)
            .join("\n"),
        );
      }
      case "read_chat":
        return text(await hub.readChat(s("chat_id"), s("message_id") || null));
      case "search_files": {
        const hits = await hub.searchDocuments(s("query"), n("limit", 8));
        if (!hits.length) return text(`No workspace files match "${s("query")}".`);
        return text(hits.map((h, i) => `${i + 1}. ${h.path}\n   ${h.snippet.replace(/\s+/g, " ")}`).join("\n"));
      }
      case "list_files": {
        const folder = s("folder") || "/workspace";
        const entries = await hub.codeListFiles(folder);
        if (!entries.length) return text(`${folder} is empty.`);
        return text(entries.map((e) => (e.type === "dir" ? `${e.name}/` : `${e.name} (${e.size} bytes)`)).join("\n"));
      }
      case "read_file":
        return text(await hub.apiReadFile(s("path")));
      case "read_memory": {
        const rows = await db.query.memoryBlocks.findMany({ where: eq(schema.memoryBlocks.userId, key.userId) });
        const block = (label: string) => rows.find((r) => r.label === label)?.content.trim() || "(empty)";
        return text(`## About the owner\n${block("memory")}\n\n## ${assistant}'s notes\n${block("notes")}`);
      }
      case "list_tasks":
        return text(describeTasks(await hub.listTasks()));
      case "remember": {
        const where = and(eq(schema.memoryBlocks.userId, key.userId), eq(schema.memoryBlocks.label, "memory"));
        const current = (await db.query.memoryBlocks.findFirst({ where }))?.content.trimEnd() ?? "";
        const fact = s("fact").replace(/\s+/g, " ").trim();
        if (hasFact(current, fact)) return text("Already in memory.");
        const next = `${current}${current ? "\n" : ""}- ${fact}`;
        if (next.length > MEMORY_BLOCK_CHARS.memory) return text("Memory is full. Ask the owner to tidy \"About you\" in NuxPilot first.", true);
        await writeMemoryBlock(db, { userId: key.userId, label: "memory", content: next, actor: "model", chatId: null });
        return text(`Remembered: ${fact}`);
      }
      case "write_file":
        await hub.codeWriteFile(s("path"), s("content"));
        return text(`Saved ${s("path")}.`);
      case "schedule": {
        const t = await hub.createTask({
          title: s("title"),
          kind: s("kind") as "reminder" | "task",
          body: s("text"),
          repeat: s("repeat") || null,
          at: s("at") || null,
          timezone: null,
          deliverTo: null,
        });
        return text(`Scheduled [${t.id}] "${t.title}" (${t.repeat ?? "once"}). Next run: ${t.nextRunText} (${t.timezone}).`);
      }
    }
    return text(`Unknown tool ${name}.`, true);
  } catch (err) {
    return text(err instanceof Error ? err.message : String(err), true);
  }
}
