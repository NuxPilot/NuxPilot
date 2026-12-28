import { describe, expect, it } from "vitest";
import { z } from "zod";
import { NO_ANSWER, promptStep } from "../src/structured-step";

const named = (name: string, message: string) => Object.assign(new Error(message), { name });
const plain = () => named("ThinkPromptError", "Model ended the turn without calling the think_final_answer tool");
const output = z.object({ ok: z.boolean() });

/** A step whose prompt() plays the given outcomes in order. */
function fakeStep(outcomes: (Error | { ok: boolean })[]) {
  const calls: { key?: string; prompt: string }[] = [];
  const step = {
    prompt: async (_name: string, o: { key?: string; prompt: string }) => {
      calls.push(o);
      const next = outcomes[calls.length - 1]!;
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return { step: step as never, calls };
}

describe("structured workflow steps", () => {
  it("asks again, under its own key, when the model answers in plain text or the wrong shape", async () => {
    const { step, calls } = fakeStep([plain(), named("ThinkPromptValidationError", "invalid"), { ok: true }]);
    expect(await promptStep(step, "investigate", { key: "1", prompt: "Look it up", output })).toEqual({ ok: true });
    expect(calls.map((c) => c.key)).toEqual(["1", "1#2", "1#3"]);
    expect(calls[0]!.prompt).toBe("Look it up");
    expect(calls[1]!.prompt).toMatch(/calling the answer tool/);
  });

  it("gives up with a message the owner can use", async () => {
    const { step } = fakeStep([plain(), plain(), plain()]);
    await expect(promptStep(step, "plan", { prompt: "Plan", output })).rejects.toThrow(NO_ANSWER);
  });

  it("passes other failures on at once", async () => {
    const { step, calls } = fakeStep([named("ThinkPromptError", "Your daily budget is used up")]);
    await expect(promptStep(step, "plan", { prompt: "Plan", output })).rejects.toThrow("daily budget");
    expect(calls).toHaveLength(1);
  });
});
