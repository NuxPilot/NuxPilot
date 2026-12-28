import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { WebSearchError } from "agents/websearch";
import type { UIMessage } from "ai";
import { beforeAll, describe, expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import { readZip } from "../../src/portability/bundle";
import type { Hub } from "../../src/agents/hub";

// The free web search through a real chat turn on the scripted model, asked for from the hub.
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => fn(hub));

function fakeSources(hub: Hub) {
  const asked: string[] = [];
  hub.searchFetch = async (url) => {
    asked.push(new URL(url).host);
    return Response.json({ query: { pages: [{ title: "Mona Lisa", index: 1, extract: "Painted by Leonardo.", fullurl: "https://en.wikipedia.org/wiki/Mona_Lisa" }] } });
  };
  return asked;
}
async function turn(hub: Hub, text: string) {
  const { id } = await hub.createChat();
  const chat = await hub.subAgent(Chat, id);
  const r = await chat.saveMessages([{ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] }]);
  expect(r.status, r.error).toBe("completed");
  const reply = ((await chat.getMessages()) as unknown as UIMessage[]).at(-1)!;
  return reply.parts.filter((p) => "toolCallId" in p) as unknown as { type: string; state: string; output?: { items?: unknown[]; basic?: boolean; note?: string }; errorText?: string }[];
}

beforeAll(() => {
  (env as unknown as Record<string, string>).FAKE_MODEL = "1";
});

describe("web search without credits", () => {
  it("answers in a chat from the free sources, and still counts as outside content", async () => {
    await inHub("search-chat", async (hub) => {
      const asked = fakeSources(hub);
      hub.fullSearch = async () => {
        throw new WebSearchError("Payment required", { code: "web_search_payment_required", status: 402 } as never);
      };
      const tools = await turn(hub, '[tool:web_search {"query":"who painted the Mona Lisa"}] [tool:set_context {"label":"notes","content":"x","action":"append"}]');
      expect(tools[0]).toMatchObject({ type: "tool-web_search", state: "output-available", output: { basic: true, items: [{ url: "https://en.wikipedia.org/wiki/Mona_Lisa" }] } });
      expect(asked).toEqual(["en.wikipedia.org"]);
      expect(JSON.stringify(tools[1])).toContain("Blocked for safety");
    });
  });

  it("goes from credits to Firecrawl to basic, tells the owner once, and keeps the sign-in out of sight", async () => {
    await inHub("search-levels", async (hub) => {
      const unpaid = async () => {
        throw new WebSearchError("Payment required", { code: "web_search_payment_required", status: 402 } as never);
      };
      const told: string[] = [];
      hub.notifyOwner = async (text) => {
        told.push(text);
        return { web: true, messenger: null, problems: [] };
      };
      fakeSources(hub);
      const free = hub.searchFetch;
      let credits = true;
      hub.searchFetch = async (url, init) => {
        const u = new URL(url);
        if (!u.host.endsWith("firecrawl.dev")) return free(url, init);
        if (u.pathname.endsWith("/register")) return Response.json({ client_id: "c1" }, { status: 201 });
        if (u.pathname.endsWith("/token")) return Response.json({ access_token: "fco_secret", refresh_token: "fcr_secret", expires_in: 3600 });
        if (u.pathname.endsWith("/revoke")) return new Response("");
        return credits ? Response.json({ success: true, data: { web: [{ url: "https://fc.example/", title: "From Firecrawl" }] } }) : Response.json({ success: false }, { status: 402 });
      };

      hub.fullSearch = unpaid;
      expect(await hub.webSearchStatus()).toMatchObject({ inUse: "basic", full: { ok: null }, firecrawl: { connected: false } });
      expect(await hub.webSearchStatus(true)).toMatchObject({ inUse: "basic", full: { ok: false, why: "paid", worked: false } });

      await expect(hub.connectFirecrawl("http://evil.example")).rejects.toThrow(/https/);
      const url = new URL(await hub.connectFirecrawl("https://me.example"));
      await hub.finishFirecrawl({ state: url.searchParams.get("state")!, code: "x" });
      expect(await hub.webSearchStatus()).toMatchObject({ inUse: "firecrawl", firecrawl: { connected: true } });
      expect((await hub.webSearch("mona lisa", 5)).items[0]!.title).toBe("From Firecrawl");

      // Sealed at rest, and in no export.
      const storage = (hub as unknown as { ctx: DurableObjectState }).ctx.storage;
      const kept = JSON.stringify([...(await storage.list({ prefix: "firecrawl/" })).values()]);
      expect(kept).toContain("ciphertext");
      expect(kept).not.toMatch(/fc[or]_secret/);
      expect(JSON.stringify(hub.settings())).not.toMatch(/fc[or]_/);
      const bundle = readZip(new Uint8Array(await (await hub.backup.exportResponse(new URL("https://x/export"))).arrayBuffer()));
      expect(bundle.manifest.counts).toBeDefined();
      expect(JSON.stringify({ ...bundle, files: [], chatImages: [] })).not.toMatch(/fc[or]_secret|web_search|firecrawl/i);

      credits = false;
      for (let i = 0; i < 3; i++) expect(await hub.webSearch(`mona lisa ${i}`, 5)).toMatchObject({ basic: true });
      expect(told).toEqual([expect.stringMatching(/Firecrawl account has no searches left/)]);
      expect(await hub.webSearchStatus()).toMatchObject({ inUse: "basic", firecrawl: { connected: true, why: "paid" } });

      expect(await hub.disconnectFirecrawl()).toBe(true);
      expect((await storage.list({ prefix: "firecrawl/" })).size).toBe(0);
      expect(await hub.webSearchStatus()).toMatchObject({ firecrawl: { connected: false } });

      hub.fullSearch = null;
    });
  });
});
