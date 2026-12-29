import { connectorError } from "../src/mcp";
import { describe, expect, it } from "vitest";
import { checkArgs, mcpToolDefs, negotiateVersion, toolsFor } from "../src/api/mcp";
import { chatTurns, completionResponse, contentText, usageChunk } from "../src/api/openai";

describe("OpenAI-compatible requests", () => {
  it("reads text from strings and content parts, leaving images out", () => {
    expect(contentText("hi")).toBe("hi");
    expect(contentText([{ type: "text", text: "a" }, { type: "image_url", image_url: { url: "x" } }, { type: "text", text: "b" }])).toBe("a\nb");
    expect(contentText(null)).toBe("");
  });

  it("turns messages into a conversation: system as a note, same-side messages joined, last from the user", () => {
    const r = chatTurns({
      stream: true,
      messages: [
        { role: "system", content: "Be brief." },
        { role: "assistant", content: "Hello!" },
        { role: "user", content: "One" },
        { role: "user", content: "Two" },
        { role: "assistant", content: "Ok" },
        { role: "tool", content: "ignored" },
        { role: "user", content: "Three" },
      ],
    });
    expect(r).toEqual({
      stream: true,
      includeUsage: false,
      turns: [
        { role: "user", text: "(The app's instructions: Be brief.)\n\nOne\n\nTwo" },
        { role: "assistant", text: "Ok" },
        { role: "user", text: "Three" },
      ],
    });
    expect(chatTurns({ messages: [{ role: "user", content: "x" }, { role: "assistant", content: "y" }] })).toEqual({ error: "The last message must be from the user." });
    expect(chatTurns({})).toHaveProperty("error");
    expect(chatTurns({ messages: [{ role: "user", content: "x".repeat(200_001) }] })).toHaveProperty("error");
  });
});

describe("token counts", () => {
  it("are real, or left out when they aren't known", () => {
    expect(completionResponse("hi", { input: 10, output: 5 }).usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
    expect(completionResponse("hi")).not.toHaveProperty("usage");
    expect(usageChunk("c", { input: 1, output: 2 })).toMatchObject({ choices: [], usage: { total_tokens: 3 } });
    const messages = [{ role: "user", content: "x" }];
    expect(chatTurns({ messages, stream: true, stream_options: { include_usage: true } })).toMatchObject({ includeUsage: true });
    expect(chatTurns({ messages, stream: true, stream_options: null })).toMatchObject({ includeUsage: false });
  });
});

describe("a connector that can't connect", () => {
  it("says why in plain words", () => {
    expect(connectorError("Failed to connect to MCP server at https://example.com/mcp: SSE error: Non-200 status code (404)")).toBe("Nothing answered as a connector at this address (404). Check the URL.");
    expect(connectorError('SSE error: Non-200 status code (503) Call reconnectMcpServer("x") to try again.')).toMatch(/problem of its own \(503\)/);
    expect(connectorError("Error POSTing to endpoint (HTTP 401): nope")).toMatch(/refused the key or sign-in \(401\)/);
    expect(connectorError("SSE error: Non-200 status code (403)", false)).toMatch(/^This service needs a sign-in or a key \(403\)/);
    expect(connectorError("Incompatible auth server: does not support dynamic client registration")).toMatch(/^This service needs a sign-in that NuxPilot can't set up\. .*remove the connector/);
    expect(connectorError("TypeError: fetch failed")).toMatch(/Couldn't reach/);
    expect(connectorError("Failed to discover MCP server capabilities: Tool list was empty")).toBe("Tool list was empty");
  });
});

describe("MCP tools", () => {
  it("names the assistant, filters by scope and by the owner's tool rules", () => {
    expect(mcpToolDefs("Ada")[0]!.title).toBe("Ask Ada");
    expect(toolsFor("Pilot", ["write"], {}).map((t) => t.name)).toEqual(["remember", "write_file", "schedule"]);
    // A task runs later as the whole assistant, so a key that may not chat can't leave one.
    const kinds = (scopes: ("write" | "chat")[]) => (toolsFor("Pilot", scopes, {}).find((t) => t.name === "schedule")!.inputSchema.properties.kind as { enum: string[] }).enum;
    expect(kinds(["write"])).toEqual(["reminder"]);
    expect(kinds(["write", "chat"])).toEqual(["reminder", "task"]);
    expect(checkArgs(toolsFor("Pilot", ["write"], {}).find((t) => t.name === "schedule")!, { title: "x", kind: "task", text: "y" })).toMatch(/must be one of reminder/);
    expect(toolsFor("Pilot", ["write"], { set_context: "ask" }).map((t) => t.name)).toEqual(["write_file", "schedule"]);
    // read_memory and ask have no rule of their own.
    expect(toolsFor("Pilot", ["read", "chat"], { search_chats: "deny", read_chat: "deny", search_files: "deny", ls: "deny", read: "deny", list_tasks: "deny" }).map((t) => t.name)).toEqual([
      "ask",
      "read_memory",
    ]);
  });

  it("checks arguments", () => {
    const schedule = mcpToolDefs("Pilot").find((t) => t.name === "schedule")!;
    expect(checkArgs(schedule, { title: "a", kind: "task" })).toBe('"text" is required.');
    expect(checkArgs(schedule, { title: "a", kind: "x", text: "t" })).toMatch(/one of/);
    expect(checkArgs(schedule, { title: 3, kind: "task", text: "t" })).toBe('"title" must be text.');
    expect(checkArgs(schedule, { title: "a", kind: "task", text: "t" })).toBeNull();
  });

  it("agrees a protocol version", () => {
    expect(negotiateVersion("2025-03-26")).toBe("2025-03-26");
    expect(negotiateVersion("2030-01-01")).toBe("2025-11-25");
  });
});
