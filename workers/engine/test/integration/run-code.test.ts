import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { tool } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Hub } from "../../src/agents/hub";
import { fileTools, runCodeTool } from "../../src/run-code";

// run_code: JavaScript in a fresh Dynamic Worker, calling only the tools it is given.
const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, "owner-code"), (hub: Hub) => fn(hub));
const run = async (hub: Hub, code: string) => {
  const t = runCodeTool({
    loader: env.LOADER,
    tools: {
      ...fileTools({ read: (p) => hub.codeReadFile(p), write: (p, c) => hub.codeWriteFile(p, c), list: (d) => hub.codeListFiles(d) }),
      twice: tool({ description: "Double a number", inputSchema: z.object({ n: z.number() }), execute: async ({ n }) => n * 2 }),
    },
  });
  return (await t.execute!({ code }, { toolCallId: "t1", messages: [] } as never)) as { result: unknown; logs: string[] };
};

describe("run_code", () => {
  it("gives the web tools the options they expect, and says when the code read nothing", async () => {
    const got: unknown[] = [];
    const t = runCodeTool({
      loader: env.LOADER,
      tools: {
        web_fetch: { ...tool({ description: "Read a page", inputSchema: z.object({ url: z.string() }) }), execute: async (i: { url: string }, { abortSignal }: { abortSignal?: AbortSignal }) => (got.push(abortSignal), `page ${i.url}`) } as never,
        ...fileTools({ read: async () => "x", write: async () => {}, list: async () => [] }),
      },
    });
    const { signal } = new AbortController();
    const go = async (code: string) => t.execute!({ code }, { toolCallId: "t1", messages: [], abortSignal: signal } as never);
    expect(await go(`async () => codemode.web_fetch({ url: "https://a.example" })`)).toEqual({ result: "page https://a.example", logs: [] });
    expect(got).toEqual([signal]);
    expect(await go(`async () => { await codemode.write_file({ path: "/workspace/a.md", content: "x" }); return 1 + 1; }`)).toEqual({ result: 2, logs: [], selfContained: true });
    expect(await go(`async () => { await codemode.read_file({ path: "/workspace/a.md" }); return 1; }`)).toEqual({ result: 1, logs: [] });
  });

  it("runs JavaScript, returns the result and console output, and calls the tools it was given", async () => {
    await inHub(async (hub) => {
      const out = await run(hub, `async () => { console.log("working"); const d = await codemode.twice({ n: 21 }); return { answer: d, days: Math.round((Date.UTC(2027,0,1) - Date.UTC(2026,11,24)) / 864e5) }; }`);
      expect(out.result).toEqual({ answer: 42, days: 8 });
      expect(out.logs.join("\n")).toContain("working");
    });
  });

  it("reads and writes workspace files, and nothing outside /workspace", async () => {
    await inHub(async (hub) => {
      const out = await run(
        hub,
        `async () => {
          await codemode.write_file({ path: "/workspace/code/out.csv", content: "a,b\\n1,2\\n3,4" });
          const text = await codemode.read_file({ path: "/workspace/code/out.csv" });
          const list = await codemode.list_files({ dir: "/workspace/code" });
          return { rows: text.split("\\n").length - 1, names: list.map((f) => f.name) };
        }`,
      );
      expect(out.result).toEqual({ rows: 2, names: ["out.csv"] });
      expect(await hub.codeReadFile("/workspace/code/out.csv")).toBe("a,b\n1,2\n3,4");

      const bad = await run(hub, `async () => { try { await codemode.read_file({ path: "/etc/passwd" }); return "read it"; } catch (e) { return String(e.message || e); } }`);
      expect(String(bad.result)).toContain("inside /workspace");
      await expect(hub.codeReadFile("/workspace/../secrets")).rejects.toThrow("inside /workspace");
    });
  });

  it("has no network of its own, and cuts a huge result", async () => {
    await inHub(async (hub) => {
      const net = await run(hub, `async () => { try { await fetch("https://example.com"); return "fetched"; } catch (e) { return "blocked"; } }`);
      expect(net.result).toBe("blocked");
      const big = await run(hub, `async () => "x".repeat(50000)`);
      expect(String(big.result)).toMatch(/\[cut: the result was \d+ characters; return less\]$/);
    });
  });
});
