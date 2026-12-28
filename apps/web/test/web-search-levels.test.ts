import { describe, expect, it } from "vitest";
import { searchLevels } from "../app/composables/useWebSearchLevels";

type Status = NonNullable<Parameters<typeof searchLevels>[0]>;
const status = (over: Partial<Status> = {}): Status => ({ inUse: "basic", full: { ok: false, why: "paid", worked: false }, firecrawl: { connected: false, ok: null }, ...over });
const byId = (s: Status | null) => Object.fromEntries(searchLevels(s).map((l) => [l.id, l]));

describe("the three levels of web search", () => {
  it("shows what each costs, and which one is in use", () => {
    expect(searchLevels(null).map((l) => l.title)).toEqual(["Basic", "Free web search", "Full"]);
    expect(searchLevels(null).some((l) => l.inUse)).toBe(false);
    expect(byId(null).firecrawl!.cost).toContain("about 500");
    const basic = byId(status());
    expect(basic.basic!.inUse).toBe(true);
    // Never had credits: nothing is wrong.
    expect(basic.full!.problem).toBeUndefined();
    expect(byId(status({ inUse: "firecrawl", firecrawl: { connected: true, ok: true } })).firecrawl).toMatchObject({ inUse: true, ready: true });
  });

  it("says in plain words why a level that worked has stopped", () => {
    expect(byId(status({ full: { ok: false, why: "paid", worked: true } })).full!.problem).toBe("Your credits have run out.");
    expect(byId(status({ firecrawl: { connected: true, ok: false, why: "paid" } })).firecrawl).toMatchObject({ ready: false, problem: expect.stringContaining("No searches left") });
    expect(byId(status({ firecrawl: { connected: false, ok: false, why: "signin" } })).firecrawl!.problem).toContain("Press Connect");
  });
});
