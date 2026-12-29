import { needsRotation, open, type Sealed, seal } from "@nuxpilot/crypto";
import type { SecretStore } from "../../web-search/firecrawl";

/** Secrets of one connection, encrypted in the hub's own storage. Exports don't read them. */
export function sealedStore(ctx: DurableObjectState, env: Env, owner: string, area: string): SecretStore {
  const id = (key: string) => `${area}/${key}`;
  const aad = (key: string) => `${owner}:${id(key)}`;
  const put = async (key: string, value: unknown) => ctx.storage.put(id(key), await seal(env, JSON.stringify(value), aad(key)));
  return {
    put,
    get: async <T>(key: string) => {
      const sealed = await ctx.storage.get<Sealed>(id(key));
      if (!sealed) return undefined;
      try {
        const value = JSON.parse(await open(env, sealed, aad(key))) as T;
        if (needsRotation(env, sealed)) await put(key, value);
        return value;
      } catch (err) {
        // A lost or changed key: the owner connects again.
        console.error(`[${area}] cannot open the stored connection`, String(err));
        return undefined;
      }
    },
    delete: async (key) => void (await ctx.storage.delete(id(key))),
  };
}
