import { describe, expect, test } from "vitest";
import { browserShot, madeImage, type ToolPart, toolFailed, toolFailure, toolFields, toolSuffix, toolSummary } from "~/utils/chat-tools";

const part = (name: string, more: Partial<ToolPart> = {}) => ({ type: `tool-${name}`, toolCallId: "1", state: "output-available", ...more }) as ToolPart;

describe("tool calls in the chat", () => {
  test("say what was done", () => {
    expect(toolSummary(part("web_search", { input: { query: "nuxt" } }))).toBe("Searched the web for “nuxt”");
    expect(toolSummary(part("delete", { input: { path: "/a.txt" } }))).toBe("Deleted /a.txt");
    expect(toolSummary(part("mcp_github", {}))).toBe("Connector: github");
  });

  test("files and other tools read as sentences, not as tool names", () => {
    expect(toolSummary(part("open_file", { input: { path: "/workspace/uploads/2026-12-26/invoice.pdf" } }))).toBe("Opened invoice.pdf");
    expect(toolSummary(part("read", { input: { path: "/workspace/notes.md" } }))).toBe("Read notes.md");
    expect(toolSummary(part("delete", { input: { path: "/workspace/a/b.txt" } }))).toBe("Deleted a/b.txt");
    expect(toolSummary(part("ls", { input: { path: "/workspace" } }))).toBe("Looked through your files");
    expect(toolSummary(part("schedule_task", { state: "output-error", input: { title: "Tea" } }))).toBe("Schedule “Tea”");
    expect(toolSummary(part("some_new_tool"))).toBe("Some new tool");
  });

  test("a failure on the Learned page never shows a tool's name", () => {
    expect(toolFailure("web_search")).toBe("Searching the web didn't work");
    expect(toolFailure("run_skill_script", "shout")).toBe("The skill “shout” didn't work");
    expect(toolFailure("mcp_github_list")).toBe("Using a connector didn't work");
    expect(toolFailure("some_new_tool")).toBe("Something I tried didn't work");
  });

  test("a blocked call never reads as if it had happened", () => {
    const blocked = part("delete", { input: { path: "/a.txt" }, output: "Blocked for safety: ..." });
    expect(toolSummary(blocked)).toBe("Delete /a.txt");
    expect(toolSuffix(blocked)).toBe("blocked for safety");
    expect(toolFailed(blocked)).toBe(true);
    const output = "Blocked for safety: ...";
    expect(toolSummary(part("web_fetch", { input: { url: "https://www.bbc.com/news" }, output }))).toBe("Read https://www.bbc.com/news");
    expect(toolSummary(part("browser", { input: { code: "x" }, output }))).toBe("Use the browser");
  });

  test("a skill that wasn't saved says so", () => {
    const skill = (output: string) => part("propose_skill", { input: { name: "reverse-text" }, output });
    const refused = skill("Skill authoring is only available in the web app. Ask the owner to continue there.");
    expect(toolSummary(refused)).toBe("Write the skill “reverse-text”");
    expect(toolSuffix(refused)).toBe("not done");
    expect(toolFailed(refused)).toBe(true);
    expect(toolSuffix(skill("Not stored: bad name"))).toBe("not done");
    const saved = skill("Stored reverse-text version 1 for review. All 2 tests passed.");
    expect(toolSummary(saved)).toBe("Wrote the skill “reverse-text”");
    expect(toolSuffix(saved)).toBe("");
    expect(toolSuffix(part("learn_skill", { input: { source: "x" }, output: 'Wrote a skill from x: "y" version 1' }))).toBe("");
  });

  test("an approval card lists what is asked in plain words", () => {
    expect(toolFields(part("web_fetch", { input: { url: "https://a.example", dryRun: true, max_items: 3, note: "" } }))).toEqual([
      { name: "Address", value: "https://a.example" },
      { name: "Dry run", value: "Yes" },
      { name: "Max items", value: "3" },
    ]);
  });

  test("screenshots are shown only as PNG or JPEG", () => {
    const shot = (mediaType: string) => part("browser", { output: { result: { type: "browser_screenshot", mediaType, data: "AA" } } });
    expect(browserShot(shot("image/png"))).toBe("data:image/png;base64,AA");
    expect(browserShot(shot("image/svg+xml"))).toBeNull();
  });

  test("a made picture must be in the images folder", () => {
    const made = (path: string) => madeImage("u1", part("generate_image", { output: { path } }));
    expect(made("/workspace/images/cat.png")).toMatchObject({ name: "cat.png", download: "/agents/hub/u1/files?path=%2Fworkspace%2Fimages%2Fcat.png" });
    expect(made("/workspace/secret.txt")).toBeNull();
  });
});
