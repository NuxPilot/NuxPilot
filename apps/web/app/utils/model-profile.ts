/** A saved model profile as /api/settings/models returns it (never the key itself). */
export interface ModelProfileView {
  id: string;
  role: string;
  provider: "workers_ai" | "gateway_catalog" | "gateway_byok" | "direct_byok" | "chatgpt_plan" | "own_server";
  model: string;
  vendor: "deepseek" | "anthropic" | "openai" | "google" | null;
  byokAlias: string | null;
  maxOutputTokens: number | null;
  contextTokens: number | null;
  inputUsdPerMtok: number | null;
  outputUsdPerMtok: number | null;
  keyHint: string | null;
}
