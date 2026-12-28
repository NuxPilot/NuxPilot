import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import { Helper } from "../../src/agents/helper";
import type { Hub } from "../../src/agents/hub";

// Helpers for the delegate tool: run by the hub, answer as text, deleted afterwards.
const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, "owner-helpers"), (hub: Hub) => fn(hub));

describe("helpers", () => {
  it("rejects a bad id, explains a failed run in words, and removes the helper afterwards", async () => {
    await inHub(async (hub) => {
      await expect(hub.runHelper("../main", "x", "main")).rejects.toThrow("Bad helper id");
      // No model is saved in tests, so the run fails; the chat model gets a sentence, not an error.
      const out = await hub.runHelper("helper-abc123def456", "Count the apples", "main");
      expect(out).toMatch(/^The helper (failed|finished)/);
      expect(hub.hasSubAgent(Helper, "helper-abc123def456")).toBe(false);
      await hub.stopHelper("helper-abc123def456"); // nothing running: a no-op
    });
  });
});
