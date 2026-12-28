import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import type { Hub } from "../../src/agents/hub";

// Connector OAuth tokens and client information sit sealed in the hub's storage.
const TOKENS = { access_token: "at-secret-1111", refresh_token: "rt-secret-2222", token_type: "Bearer", expires_in: 3600 };
const CLIENT = { client_id: "client-abc", client_secret: "cs-secret-3333", redirect_uris: ["https://x/callback"] };

const provider = (h: Hub) => {
  const p = h.createMcpOAuthProvider("https://web.example/agents/hub/u/callback") as unknown as {
    serverId: string;
    clientId: string;
    saveTokens(t: unknown): Promise<void>;
    tokens(): Promise<unknown>;
    saveClientInformation(c: unknown): Promise<void>;
    clientInformation(): Promise<unknown>;
    tokenKey(clientId: string): string;
    clientInfoKey(clientId: string): string;
    saveDiscoveryState(s: unknown): Promise<void>;
    discoveryStateKey(): string;
    clearServerStorage(): Promise<void>;
  };
  p.serverId = "srv1";
  return p;
};
const raw = (h: Hub) => (h as unknown as { ctx: DurableObjectState }).ctx.storage;

describe("connector credentials at rest", () => {
  it("shows NuxPilot, not the hub's id, on the service's sign-in page", async () => {
    await runInDurableObject(await getAgentByName(env.Hub, "owner-mcp-name"), async (h: Hub) => {
      const p = provider(h) as unknown as { clientMetadata: { client_name: string; redirect_uris: string[] }; tokenKey(c: string): string };
      expect(p.clientMetadata).toMatchObject({ client_name: "NuxPilot", redirect_uris: [expect.stringContaining("/callback")] });
      expect(p.tokenKey("c")).toContain("/owner-mcp-name/");
    });
  });

  it("seals tokens and client information, and reads them back", async () => {
    await runInDurableObject(await getAgentByName(env.Hub, "owner-mcp"), async (h: Hub) => {
      const p = provider(h);
      await p.saveClientInformation(CLIENT);
      await p.saveTokens(TOKENS);
      for (const key of [p.tokenKey("client-abc"), p.clientInfoKey("client-abc")]) {
        const stored = JSON.stringify(await raw(h).get(key));
        expect(stored).toContain("__sealed");
        for (const s of ["at-secret", "rt-secret", "cs-secret"]) expect(stored).not.toContain(s);
      }
      expect(await p.tokens()).toEqual(TOKENS);
      expect(await p.clientInformation()).toEqual(CLIENT);

      // A fresh provider (as after a restart) opens them too.
      const again = provider(h);
      again.clientId = "client-abc";
      expect(await again.tokens()).toEqual(TOKENS);

      // Non-secret entries pass through unchanged.
      await p.saveDiscoveryState({ authorizationServerUrl: "https://auth.example" });
      expect(await raw(h).get(p.discoveryStateKey())).toEqual({ authorizationServerUrl: "https://auth.example" });

      // Removing the server clears everything, sealed or not.
      await p.clearServerStorage();
      expect([...(await raw(h).list({ prefix: "/owner-mcp/srv1/" })).keys()]).toEqual([]);
    });
  });

  it("seals tokens stored before sealing on first read", async () => {
    await runInDurableObject(await getAgentByName(env.Hub, "owner-mcp-2"), async (h: Hub) => {
      const p = provider(h);
      p.clientId = "client-old";
      await raw(h).put(p.tokenKey("client-old"), TOKENS); // as the SDK stored it before
      expect(await p.tokens()).toEqual(TOKENS);
      const stored = JSON.stringify(await raw(h).get(p.tokenKey("client-old")));
      expect(stored).toContain("__sealed");
      expect(stored).not.toContain("at-secret");
      expect(await p.tokens()).toEqual(TOKENS);
    });
  });

  it("reads a token sealed for another user as signed out", async () => {
    const sealed = await runInDurableObject(await getAgentByName(env.Hub, "owner-mcp-3"), async (h: Hub) => {
      const p = provider(h);
      p.clientId = "c";
      await p.saveTokens(TOKENS);
      return raw(h).get(p.tokenKey("c"));
    });
    await runInDurableObject(await getAgentByName(env.Hub, "owner-mcp-4"), async (h: Hub) => {
      const p = provider(h);
      p.clientId = "c";
      await raw(h).put(p.tokenKey("c").replace("owner-mcp-3", "owner-mcp-4"), sealed);
      expect(await p.tokens()).toBeUndefined();
    });
  });
});

describe("connector bearer tokens", () => {
  it("are sealed beside the OAuth tokens and sent through the provider", async () => {
    await runInDurableObject(await getAgentByName(env.Hub, "owner-bearer"), async (h: Hub) => {
      const p = h.createMcpOAuthProvider("https://web.example/cb") as unknown as {
        serverId: string;
        saveBearer(id: string, t: string | null): Promise<void>;
        bearerKey(id?: string): string;
        tokens(): Promise<unknown>;
      };
      await p.saveBearer("notion", "bt-secret-4444");
      p.serverId = "notion";
      expect(await p.tokens()).toEqual({ access_token: "bt-secret-4444", token_type: "Bearer" });
      const stored = JSON.stringify(await raw(h).get(p.bearerKey("notion")));
      expect(stored).toContain("__sealed");
      expect(stored).not.toContain("bt-secret");
      await p.saveBearer("notion", null);
      expect(await p.tokens()).toBeUndefined();
    });
  });

  it("move out of the SDK's server table for connectors added before", async () => {
    await runInDurableObject(await getAgentByName(env.Hub, "owner-bearer-old"), async (h: Hub) => {
      const sql = (h as unknown as { ctx: DurableObjectState }).ctx.storage.sql;
      const options = JSON.stringify({ transport: { headers: { Authorization: "Bearer old-secret-5555", "X-Other": "1" } } });
      sql.exec(
        "INSERT OR REPLACE INTO cf_agents_mcp_servers (id, name, server_url, client_id, auth_url, callback_url, server_options) VALUES ('old', 'Old', 'https://old.example/mcp', NULL, NULL, 'https://web.example/cb', ?)",
        options,
      );
      expect(await h.sealConnectorBearers()).toBe(1);
      const row = sql.exec("SELECT server_options FROM cf_agents_mcp_servers WHERE id = 'old'").one() as { server_options: string };
      expect(row.server_options).not.toContain("old-secret");
      expect(JSON.parse(row.server_options).transport.headers).toEqual({ "X-Other": "1" });
      const p = h.createMcpOAuthProvider("https://web.example/cb") as unknown as { serverId: string; tokens(): Promise<unknown> };
      p.serverId = "old";
      expect(await p.tokens()).toEqual({ access_token: "old-secret-5555", token_type: "Bearer" });
      expect(await h.sealConnectorBearers()).toBe(0);
    });
  });

  it("never reach the server table when a connector is added", async () => {
    await runInDurableObject(await getAgentByName(env.Hub, "owner-bearer-new"), async (h: Hub) => {
      // Nothing answers at this address in tests: the connection fails, the row is still written.
      await h.addServer({ name: "Notes", url: "https://notes.invalid/mcp", bearerToken: "new-secret-6666" }).catch(() => {});
      const sql = (h as unknown as { ctx: DurableObjectState }).ctx.storage.sql;
      const rows = sql.exec("SELECT server_options FROM cf_agents_mcp_servers").toArray() as { server_options: string | null }[];
      expect(rows.length).toBe(1);
      expect(JSON.stringify(rows)).not.toContain("new-secret");
      const p = h.createMcpOAuthProvider("https://web.example/cb") as unknown as { serverId: string; tokens(): Promise<unknown> };
      p.serverId = "notes";
      expect(await p.tokens()).toEqual({ access_token: "new-secret-6666", token_type: "Bearer" });
    });
  });

  it("go in the header the service wants, sealed, also after a restart", async () => {
    await runInDurableObject(await getAgentByName(env.Hub, "owner-key-header"), async (h: Hub) => {
      const seen: { host: string; key: string | null; auth: string | null }[] = [];
      const real = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const r = new Request(input, init);
        seen.push({ host: new URL(r.url).host, key: r.headers.get("x-api-key"), auth: r.headers.get("authorization") });
        return new Response("no", { status: 403 });
      }) as typeof fetch;
      try {
        await expect(h.addServer({ name: "Exa", url: "https://exa.example/mcp", bearerToken: "hk-secret-7777", keyHeader: "x-api-key" })).rejects.toThrow(/refused the key or sign-in \(403\)/);
        expect(seen.length).toBeGreaterThan(0);
        for (const r of seen) expect(r).toEqual({ host: "exa.example", key: "hk-secret-7777", auth: null });

        const store = (h as unknown as { ctx: DurableObjectState }).ctx.storage;
        expect(JSON.stringify(store.sql.exec("SELECT * FROM cf_agents_mcp_servers").toArray())).not.toContain("hk-secret");
        expect(JSON.stringify([...(await store.list({ prefix: "/owner-key-header/" })).values()])).not.toContain("hk-secret");

        // As after a restart: the connection is made again from what is stored.
        const mcp = h.mcp as unknown as { mcpConnections: Record<string, unknown>; servers: { restore(n: string): Promise<void> } };
        seen.length = 0;
        delete mcp.mcpConnections.exa;
        await mcp.servers.restore("owner-key-header");
        await h.reconnectServer("exa").catch(() => {});
        expect(seen.length).toBeGreaterThan(0);
        for (const r of seen) expect(r).toMatchObject({ key: "hk-secret-7777", auth: null });
        expect((await h.listServers())[0]!.error).toMatch(/refused the key or sign-in/);

        // Without a key, the message says one is needed.
        await expect(h.addServer({ name: "Bare", url: "https://bare.example/mcp" })).rejects.toThrow(/needs a sign-in or a key \(403\)/);
        expect((await h.listServers()).find((s) => s.id === "bare")!.error).toMatch(/needs a sign-in or a key/);
      } finally {
        globalThis.fetch = real;
      }
    });
  });
});
