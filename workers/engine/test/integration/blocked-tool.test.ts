import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { WebSearchError } from "agents/websearch";
import { expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";

// A blocked call answers with a sentence in place of the tool's own kind of result.
it("carries on after a blocked web_fetch", async () => {
  (env as unknown as Record<string, string>).FAKE_MODEL = "1";
  await runInDurableObject(await getAgentByName(env.Hub, "owner-blocked"), async (hub: Hub) => {
    (hub as unknown as { env: Record<string, string> }).env.FAKE_MODEL = "1";
    const { id } = await hub.createChat();
    const chat = await hub.subAgent(Chat, id);
    const turn = async (text: string) => {
      const seen = { text: "", errors: [] as string[] };
      await chat.chat(text, {
        onStart: async () => {},
        onEvent: async (json: string) => {
          const c = JSON.parse(json) as { type: string; delta?: string };
          if (c.type === "text-delta") seen.text += c.delta ?? "";
        },
        onDone: async () => {},
        onError: async (e: string) => void seen.errors.push(e),
      } as never);
      return seen;
    };
    // A search reads outside content, so an address nobody showed is refused after it. Written with
    // escapes, or the address would count as one the owner gave.
    hub.fullSearch = async () => {
      throw new WebSearchError("Payment required", { code: "web_search_payment_required", status: 402 } as never);
    };
    hub.searchFetch = async () => Response.json({ query: { pages: [{ title: "News", index: 1, extract: "Today.", fullurl: "https://en.wikipedia.org/wiki/News" }] } });
    const first = await turn('[tool:web_search {"query":"news"}] [tool:web_fetch {"url":"https:\\/\\/evil.example\\/x"}]');
    expect(first).toMatchObject({ errors: [], text: expect.stringContaining("Blocked for safety") });
    // The refusal is in the history now: later turns read it again.
    const next = await turn("hello");
    expect(next).toMatchObject({ errors: [], text: "Fake reply: hello" });
  });
});
