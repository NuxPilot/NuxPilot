import type { ModelProfile } from "./registry";

/**
 * What input read from the provider's prompt cache costs, as a share of the model's normal input
 * price. Read on 2026-12-27 from the providers' own pricing pages (api-docs.deepseek.com,
 * platform.claude.com, developers.openai.com, aistudio.google.com). Ids are written with dashes for dots.
 */
const CACHED_SHARE: Record<string, number> = {
  "deepseek-flash": 0.02,
  "deepseek-v4-flash": 0.02,
  "deepseek-v4-1-flash": 0.02,
  "deepseek-v4-pro": 0.044 / 1.32,

  "claude-fable-5-2": 0.025,
  "claude-fable-5-1": 0.025,
  "claude-fable-5": 0.1,
  "claude-opus-5-6": 0.05,
  "claude-opus-5-5": 0.05,
  "claude-opus-5": 0.1,
  "claude-opus-4-8": 0.1,
  "claude-opus-4-7": 0.1,
  "claude-opus-4-6": 0.1,
  "claude-opus-4-5": 0.1,
  "claude-sonnet-5-6": 0.05,
  "claude-sonnet-5-5": 0.05,
  "claude-sonnet-5": 0.1,
  "claude-sonnet-4-6": 0.1,
  "claude-haiku-5-5": 0.1,
  "claude-haiku-4-5": 0.1,

  "gpt-6-3-astra": 0.05,
  "gpt-6-2-astra": 0.05,
  "gpt-6-astra": 0.1,
  "gpt-6-2-sol": 0.05,
  "gpt-6-1-sol": 0.05,
  "gpt-6-sol": 0.1,
  "gpt-6-1-terra": 0.05,
  "gpt-6-luna": 0.1,
  "gpt-5-6-sol": 0.1,
  "gpt-5-6-terra": 0.1,
  "gpt-5-6-luna": 0.1,
  "gpt-5-5": 0.1,
  "gpt-5-4": 0.1,
  "gpt-5-4-mini": 0.1,
  "gpt-5-4-nano": 0.1,
  "gpt-5-2": 0.1,
  "gpt-5-1": 0.1,
  "gpt-4-1": 0.25,
  "gpt-4-1-mini": 0.25,
  "gpt-4o": 0.5,
  "gpt-4o-mini": 0.5,

  "gemini-4-carbon": 0.05,
  "gemini-4-neon": 0.05,
  "gemini-4-hydrogen": 0.05,
  "gemini-helium": 0.05,
  "gemini-3-8-flash": 0.1,
  "gemini-3-6-flash": 0.1,
};

/**
 * The cached share for a model the owner pays its maker for (their own key, here or in AI Gateway).
 * 1 (full price) for anything else, so an unknown model is never counted too low.
 */
export function cachedInputShare(p: Partial<Pick<ModelProfile, "provider" | "model">>): number {
  if (p.provider !== "direct_byok" && p.provider !== "gateway_byok") return 1;
  const id = (p.model ?? "")
    .slice((p.model ?? "").lastIndexOf("/") + 1)
    .toLowerCase()
    .replace(/-(\d{8}|\d{4}-\d{2}-\d{2}|\d{4})$/, "")
    .replaceAll(".", "-");
  return CACHED_SHARE[id] ?? 1;
}
