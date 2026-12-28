import { cleanToolRules, planToolRules, TOOL_CATALOG } from "@nuxpilot/db";
import { describe, expect, it } from "vitest";

describe("tool rules", () => {
  it("keeps only known tools set to ask or deny", () => {
    expect(cleanToolRules({ web_search: "ask", delete: "deny", read: "allow", made_up: "deny", browser: "maybe" })).toEqual({ web_search: "ask", delete: "deny" });
    expect(cleanToolRules(null)).toEqual({});
    expect(cleanToolRules(["deny"])).toEqual({});
  });

  it("asks in the web chat, and turns ask tools off where nobody can approve", () => {
    const rules = cleanToolRules({ web_search: "ask", delete: "deny" });
    const names = ["web_search", "delete", "read", "mcp_notes_create"];
    expect(planToolRules(rules, names, true)).toEqual({ off: ["delete"], ask: ["web_search"] });
    expect(planToolRules(rules, names, false)).toEqual({ off: ["web_search", "delete"], ask: [] });
  });

  it("lists each tool once, with a label and a hint", () => {
    const names = TOOL_CATALOG.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(TOOL_CATALOG.every((t) => t.label && t.hint && !t.name.startsWith("mcp_"))).toBe(true);
  });
});
