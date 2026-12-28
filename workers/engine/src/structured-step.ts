import type { ThinkPromptError, ThinkWorkflowStep } from "@cloudflare/think/workflows";
import type { z } from "zod";

/**
 * `step.prompt()`, asked again when the model answers in plain text (or in the wrong shape)
 * instead of through the answer tool. Some models do that now and then, and one slip would
 * otherwise fail the whole job. The conversation still holds the first answer, so asking again
 * is cheap: the model mostly only has to hand the same answer over in the right form.
 */
const TRIES = 3;

const ASK_AGAIN =
  "Your last answer could not be used: it has to be given by calling the answer tool, with arguments that match its form. " +
  "If the work for this step is finished, call that tool now with the same answer. If not, finish it first, then call the tool. Do not reply in plain text.";

/** What the owner reads when no try worked. */
export const NO_ANSWER =
  "The model didn't give its answer in the form asked for, even when asked again. Try again, or choose another model in Settings → Model.";

/** The model finished its turn, but without a usable structured answer. Other failures are not worth asking again. */
export function gaveNoAnswer(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "ThinkPromptValidationError" || (err.name === "ThinkPromptError" && /without calling the .* tool/i.test(err.message));
}

type Options<S extends z.ZodType> = Parameters<ThinkWorkflowStep["prompt"]>[1] & { output: S };

export async function promptStep<S extends z.ZodType>(step: ThinkWorkflowStep, name: string, options: Options<S>): Promise<z.infer<S>> {
  for (let attempt = 1; ; attempt++) {
    try {
      const again = attempt > 1 ? { prompt: ASK_AGAIN, key: `${options.key ?? ""}#${attempt}` } : {};
      return (await step.prompt(name, { ...options, ...again })) as z.infer<S>;
    } catch (err) {
      if (!gaveNoAnswer(err)) throw err;
      console.warn("[workflow] no structured answer", JSON.stringify({ step: name, attempt, error: (err as ThinkPromptError).message }));
      if (attempt >= TRIES) throw new Error(NO_ANSWER, { cause: err });
    }
  }
}
