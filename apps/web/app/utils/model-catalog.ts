import type { ModelProfileView } from "./model-profile";

/**
 * What Settings → Model offers: who makes the model, how it is paid for, and prices to fill in.
 * With the owner's own key the model list is live (/api/settings/models/available); only the
 * AI Gateway routes, which have no list to ask for, use the short list here.
 */
export type Vendor = NonNullable<ModelProfileView["vendor"]>;
export type Maker = "cloudflare" | Vendor | "own" | "other";
export type Route = "direct_byok" | "gateway_catalog" | "gateway_byok" | "chatgpt_plan" | "own_server";

/** USD per million tokens. */
export interface Price { input: number; output: number }
export interface GatewayModel { id: string; name: string; price: Price }
interface MakerInfo { value: Maker; label: string; description: string; keyUrl?: string; keySite?: string; gateway: GatewayModel[] }

/** Checked on 2026-12-26 on developers.cloudflare.com/ai/models. The ids are Cloudflare's (dots, not dashes). */
export const MAKERS: MakerInfo[] = [
  { value: "cloudflare", label: "Cloudflare", description: "No key needed", gateway: [] },
  {
    value: "deepseek",
    label: "DeepSeek",
    description: "Flash and Pro models",
    keyUrl: "https://platform.deepseek.com/api_keys",
    keySite: "platform.deepseek.com",
    gateway: [
      { id: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash", price: { input: 0.3, output: 1.2 } },
      { id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro", price: { input: 1.74, output: 3.48 } },
    ],
  },
  {
    value: "anthropic",
    label: "Anthropic",
    description: "Claude models",
    keyUrl: "https://platform.claude.com/settings/keys",
    keySite: "platform.claude.com",
    gateway: [
      { id: "anthropic/claude-sonnet-5.6", name: "Claude Sonnet 5.6", price: { input: 2, output: 10 } },
      { id: "anthropic/claude-opus-5.6", name: "Claude Opus 5.6", price: { input: 4, output: 20 } },
      { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5", price: { input: 0.5, output: 2.5 } },
    ],
  },
  {
    value: "openai",
    label: "OpenAI",
    description: "GPT models",
    keyUrl: "https://platform.openai.com/api-keys",
    keySite: "platform.openai.com",
    gateway: [
      { id: "openai/gpt-6.2-sol", name: "GPT-6.2 Sol", price: { input: 2, output: 10 } },
      { id: "openai/gpt-6.3-astra", name: "GPT-6.3 Astra", price: { input: 8, output: 40 } },
      { id: "openai/gpt-6.1-terra", name: "GPT-6.1 Terra", price: { input: 1, output: 5 } },
      { id: "openai/gpt-6-luna", name: "GPT-6 Luna", price: { input: 0.1, output: 0.5 } },
    ],
  },
  {
    value: "google",
    label: "Google",
    description: "Gemini models",
    keyUrl: "https://aistudio.google.com/apikey",
    keySite: "aistudio.google.com",
    gateway: [
      { id: "google/gemini-3.8-flash", name: "Gemini 3.8 Flash", price: { input: 0.75, output: 3.75 } },
      { id: "google/gemini-4-carbon", name: "Gemini 4 Carbon", price: { input: 4, output: 20 } },
      { id: "google/gemini-4-neon", name: "Gemini 4 Neon", price: { input: 3, output: 15 } },
    ],
  },
  { value: "own", label: "My own server", description: "LM Studio, Ollama…", gateway: [] },
  { value: "other", label: "Another provider", description: "Through AI Gateway", gateway: [] },
];

export const makerInfo = (maker: Maker) => MAKERS.find((m) => m.value === maker)!;

/** DeepSeek's own prices at peak hours (api-docs.deepseek.com, 2026-12-26). Other hours cost half. */
const DEEPSEEK: Record<string, Price> = {
  "deepseek-flash": { input: 0.3, output: 1.2 },
  "deepseek-v4-pro": { input: 1.32, output: 3.96 },
};

/** A maker's own spelling of a gateway id: `anthropic/claude-opus-5.6` is `claude-opus-5-6` there. */
const ownId = (vendor: Vendor, id: string) => {
  const bare = id.slice(id.indexOf("/") + 1);
  return vendor === "anthropic" ? bare.replaceAll(".", "-") : bare;
};

/** Known price of a model, to fill the price boxes. A dated id counts as its model. Null = unknown. */
export function knownPrice(maker: Maker, route: Route, id: string): Price | null {
  // A ChatGPT plan is a monthly price: its use costs nothing extra.
  if (maker === "cloudflare" || maker === "other" || maker === "own" || route === "chatgpt_plan") return null;
  const list = makerInfo(maker).gateway;
  if (route !== "direct_byok") return list.find((m) => m.id === id)?.price ?? null;
  if (maker === "deepseek") return DEEPSEEK[id] ?? null;
  const undated = id.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "");
  return list.find((m) => ownId(maker, m.id) === undated)?.price ?? null;
}

/** Which maker and route a saved profile stands for. */
export function describeProfile(p: Pick<ModelProfileView, "provider" | "vendor" | "model">): { maker: Maker; route: Route } {
  if (p.provider === "workers_ai") return { maker: "cloudflare", route: "direct_byok" };
  if (p.provider === "direct_byok") return { maker: p.vendor ?? "anthropic", route: "direct_byok" };
  if (p.provider === "chatgpt_plan") return { maker: "openai", route: "chatgpt_plan" };
  if (p.provider === "own_server") return { maker: "own", route: "own_server" };
  const prefix = p.model.split("/")[0];
  const known = MAKERS.find((m) => m.value === prefix && m.gateway.length);
  return { maker: known?.value ?? "other", route: p.provider };
}

/** Whose model it is and how it is paid for, e.g. "DeepSeek (your key)". */
export function providerLabel(provider: string, vendor: Vendor | null | undefined, model: string): string {
  if (provider === "workers_ai") return "Cloudflare Workers AI";
  if (provider === "direct_byok") return `${makerInfo(vendor ?? "anthropic").label} (your key)`;
  if (provider === "chatgpt_plan") return "OpenAI (your ChatGPT plan)";
  if (provider === "own_server") return "Your own server";
  const { maker } = describeProfile({ provider: provider as Route, vendor: vendor ?? null, model });
  const who = maker === "other" ? "AI Gateway" : `${makerInfo(maker).label} through AI Gateway`;
  return provider === "gateway_byok" ? `${who} (your key)` : who;
}

/** Context sizes offered for an own server. More takes more graphics memory; the assistant itself takes about 12K. */
export const CONTEXT_SIZES = [24_576, 32_768, 65_536, 131_072, 262_144];
export const DEFAULT_CONTEXT = 32_768;
/** The sizes a model can take, up to its own limit, and always the one already chosen. */
export function contextSizes(most: number | undefined, chosen?: number | null): number[] {
  const sizes = CONTEXT_SIZES.filter((n) => !most || n <= most);
  if (most && most < CONTEXT_SIZES.at(-1)! && !sizes.includes(most)) sizes.push(most);
  if (chosen && !sizes.includes(chosen)) sizes.push(chosen);
  return sizes.sort((a, b) => a - b);
}
/** 32768 → "32K", as these sizes are named. */
export const sizeLabel = (n: number) => `${Math.round(n / 1024)}K`;

/** 1048576 → "1M", 200000 → "200K". */
export const contextLabel = (tokens: number) => (tokens >= 1_000_000 ? `${Math.round(tokens / 1_000_000)}M` : `${Math.round(tokens / 1000)}K`);
