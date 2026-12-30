import { isFakeModel } from "./fake";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { DirectVendor, ModelProvider, ModelRole } from "@nuxpilot/db/schema";
import { defaultSettingsMiddleware, type LanguageModel, wrapLanguageModel } from "ai";
import { createAI } from "agents/models/ai-sdk";
import { chatGptModel } from "./chatgpt";
import { fakeModel } from "./fake";
import { DEFAULT_CONTEXT, type OwnServer, ownServerModel, ready, serverFetch } from "./own-server";

export type { ModelProvider, ModelRole };

export interface ModelProfile {
  provider: ModelProvider;
  model: string;
  vendor?: DirectVendor | null;
  byokAlias?: string | null;
  /** Direct BYOK only: decrypted key. Never leaves the engine. */
  apiKey?: string | null;
  /** own_server only: where it is. Null once the owner removed it. */
  server?: OwnServer | null;
  /** How many tokens it takes in; longer chats are summarised to fit (fit.ts). Null = unknown. */
  contextTokens?: number | null;
  maxOutputTokens?: number | null;
  inputUsdPerMtok?: number | null;
  outputUsdPerMtok?: number | null;
}

/** Workers AI default, used until the owner saves a profile (and as the env override in dev). */
export function defaultProfile(env: Env): ModelProfile {
  return {
    provider: (env.MODEL_PROVIDER || "workers_ai") as ModelProvider,
    model: env.MODEL_ID || "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    vendor: "anthropic",
    byokAlias: env.BYOK_ALIAS || undefined,
    apiKey: env.ANTHROPIC_API_KEY || undefined,
  };
}

/**
 * Resolve a profile to an AI SDK model through `createAI`, so every route gets AI Gateway
 * logging/caching. Tier and alias are only ever read from server-side config, never from a client.
 */
export function resolveModel(env: Env, profile: ModelProfile, metadata: Record<string, string> = {}): LanguageModel {
  // End-to-end tests only: `wrangler dev --var FAKE_MODEL:1` (never in wrangler.jsonc). See fake.ts.
  if (isFakeModel(env)) return fakeModel(metadata.agent);
  if (profile.provider === "chatgpt_plan") {
    const owner = metadata.user;
    if (!owner) throw new Error("A ChatGPT plan model needs to know whose plan it is");
    return chatGptModel(profile.model, async (refused) => {
      // Loaded here: "agents" only runs inside a Worker, and this file is also read by plain unit tests.
      const { getAgentByName } = await import("agents");
      return (await getAgentByName(env.Hub, owner)).chatGptAccess(refused);
    });
  }
  if (profile.provider === "own_server") {
    if (!profile.server) return failing(profile.model, NO_SERVER);
    return ownServerModel(profile.server, profile.model, profile.contextTokens ?? DEFAULT_CONTEXT, metadata.agent, serverFetch(env));
  }
  // Self-hosted (selfhost/): no Workers AI and no AI Gateway, so only the owner's own keys work.
  if (!env.AI && profile.provider !== "direct_byok") {
    return failing(profile.model, NO_CLOUDFLARE);
  }
  const ai = env.AI ? createAI({ binding: env.AI, metadata: { app: "nuxpilot", ...metadata } }) : null;
  switch (profile.provider) {
    case "workers_ai":
    case "gateway_catalog":
      // languageModel() accepts any configured id string ('@cf/...' or 'provider/model').
      return ai!.languageModel(profile.model);
    case "gateway_byok":
      if (!profile.byokAlias) throw new Error("gateway_byok profile needs a byokAlias");
      return ai!.languageModel(profile.model, { byokAlias: profile.byokAlias });
    case "direct_byok": {
      if (!profile.apiKey) throw new Error("direct_byok profile needs an API key");
      const vendor = profile.vendor ?? "anthropic";
      const direct = directModel(vendor, profile.apiKey, profile.model);
      const model = ai ? ai(direct, { vendorKey: "request" }) : direct;
      // DeepSeek thinks before every answer unless told not to.
      if (vendor !== "deepseek" || !NO_THINKING.has(metadata.agent ?? "")) return model;
      return wrapLanguageModel({
        model,
        middleware: defaultSettingsMiddleware({ settings: { providerOptions: { deepseek: { thinking: { type: "disabled" } } } } }),
      });
    }
  }
}

/** How many tokens this model takes in right now. Null = unknown. Fails when the owner's server is off. */
export async function contextOf(env: Env, profile: ModelProfile): Promise<number | null> {
  if (isFakeModel(env)) return null;
  if (profile.provider !== "own_server") return profile.contextTokens ?? null;
  if (!profile.server) throw new Error(NO_SERVER);
  return (await ready(profile.server, profile.model, profile.contextTokens ?? DEFAULT_CONTEXT, serverFetch(env))).context;
}

const NO_SERVER = "Your model server isn't connected any more. Connect it again in Settings → Model.";
const NO_CLOUDFLARE = "This NuxPilot runs without Cloudflare's models. Add an API key from DeepSeek, Anthropic, OpenAI or Google, or connect your ChatGPT plan or your own model server, in Settings → Model.";

/**
 * Stands in for a model that can't work, and says why when it is used. Not when it is made: Think
 * makes the default model before each turn, also when the owner's own model then answers, and a
 * backup can still take over.
 */
function failing(modelId: string, why: string): LanguageModel {
  const fail = async (): Promise<never> => {
    throw new Error(why);
  };
  return { specificationVersion: "v4", provider: "none", modelId, supportedUrls: {}, doGenerate: fail, doStream: fail };
}

/**
 * Agents that run DeepSeek without thinking:
 * - chat titles, photo descriptions and the Settings test have a small output limit, which
 *   thinking would use up, leaving an empty answer;
 * - research and the nightly review must answer through a tool, and DeepSeek doesn't support a
 *   forced tool call while thinking (it then answers in plain text and the job fails).
 */
const NO_THINKING = new Set(["title", "vision", "settings-test", "research", "reflection"]);

function directModel(vendor: DirectVendor, apiKey: string, model: string) {
  switch (vendor) {
    case "deepseek":
      return createDeepSeek({ apiKey })(model);
    case "anthropic":
      return createAnthropic({ apiKey })(model);
    case "openai":
      return createOpenAI({ apiKey })(model);
    case "google":
      return createGoogleGenerativeAI({ apiKey })(model);
  }
}

/**
 * A chat's own model choice, checked: "" (Settings' chat model), "background", or "wa:" plus a
 * Workers AI id. Anything else (a URL, another provider's id) is refused: only models that need
 * no key can be picked per chat.
 */
export function parseModelChoice(choice: unknown): string {
  const c = String(choice ?? "").trim();
  if (c === "" || c === "background" || /^wa:@cf\/[\w.\-/]{1,120}$/.test(c)) return c;
  throw new Error("Unknown model choice");
}
