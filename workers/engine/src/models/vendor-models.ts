import type { DirectVendor } from "@nuxpilot/db/schema";

/** One model a provider key can use, as Settings → Model lists it. */
export interface VendorModel {
  id: string;
  name: string;
  /** Context window in tokens, when the maker says. */
  context?: number;
  /** Whether it can see pictures. Undefined = the maker's list doesn't say. */
  images?: boolean;
}

const VENDOR_NAMES: Record<DirectVendor, string> = { deepseek: "DeepSeek", anthropic: "Anthropic", openai: "OpenAI", google: "Google" };

function listRequest(vendor: DirectVendor, apiKey: string): { url: string; headers: Record<string, string> } {
  switch (vendor) {
    case "deepseek":
      return { url: "https://api.deepseek.com/models", headers: { authorization: `Bearer ${apiKey}` } };
    case "openai":
      return { url: "https://api.openai.com/v1/models", headers: { authorization: `Bearer ${apiKey}` } };
    case "anthropic":
      return { url: "https://api.anthropic.com/v1/models?limit=1000", headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" } };
    case "google":
      return { url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", headers: { "x-goog-api-key": apiKey } };
  }
}

/** OpenAI's list has no capabilities, so what can't chat is recognised by name. */
const NOT_CHAT = /embedding|whisper|tts|transcribe|audio|realtime|image|dall-e|moderation|sora|babbage|davinci|instruct/i;

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);

/** Turns a maker's model list into ours, keeping only models that can chat. */
export function parseVendorModels(vendor: DirectVendor, body: unknown): VendorModel[] {
  const b = (body ?? {}) as { data?: unknown; models?: unknown };
  const rows = (vendor === "google" ? b.models : b.data) as Row[] | undefined;
  if (!Array.isArray(rows)) return [];
  const out: VendorModel[] = [];
  const sorted = vendor === "openai" ? [...rows].sort((x, y) => (num(y.created) ?? 0) - (num(x.created) ?? 0)) : rows;
  for (const r of sorted) {
    if (vendor === "google") {
      const id = str(r.name)?.replace(/^models\//, "");
      const methods = r.supportedGenerationMethods;
      if (!id || !Array.isArray(methods) || !methods.includes("generateContent") || NOT_CHAT.test(id)) continue;
      out.push({ id, name: str(r.displayName) ?? id, context: num(r.inputTokenLimit) });
      continue;
    }
    const id = str(r.id);
    if (!id) continue;
    if (vendor === "openai") {
      if (!NOT_CHAT.test(id)) out.push({ id, name: id });
    } else if (vendor === "anthropic") {
      const image = (r.capabilities as { image_input?: { supported?: boolean } } | null)?.image_input?.supported;
      out.push({ id, name: str(r.display_name) ?? id, context: num(r.max_input_tokens), images: image });
    } else {
      const input = r.input_modalities;
      out.push({ id, name: str(r.name) ?? id, context: num(r.context_window), images: Array.isArray(input) ? input.includes("image") : undefined });
    }
  }
  return out;
}

/** Asks the maker which models this key can use. Errors are worded for the owner and never hold the key. */
export async function fetchVendorModels(vendor: DirectVendor, apiKey: string, fetcher: typeof fetch = fetch): Promise<VendorModel[]> {
  const name = VENDOR_NAMES[vendor];
  // A key with a line break or an accent in it would make an invalid header, whose error quotes it.
  if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new Error(`That doesn't look like a ${name} API key. Copy it again, without spaces.`);
  const { url, headers } = listRequest(vendor, apiKey);
  let res: Response;
  try {
    res = await fetcher(url, { headers, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new Error(`Couldn't reach ${name}. Try again in a moment.`);
  }
  if (!res.ok) {
    await res.body?.cancel();
    // Google answers 400 for a bad key.
    if (res.status === 401 || res.status === 403 || (vendor === "google" && res.status === 400)) {
      throw new Error(`${name} refused this API key. Check that it was copied in full and is still active.`);
    }
    throw new Error(`${name} couldn't list its models (${res.status}). Try again in a moment.`);
  }
  const models = parseVendorModels(vendor, await res.json().catch(() => null));
  if (!models.length) throw new Error(`${name} didn't list any chat models for this key.`);
  return models;
}
