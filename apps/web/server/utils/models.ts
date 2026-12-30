import { DIRECT_VENDORS, MODEL_PROVIDERS, MODEL_ROLES } from "@nuxpilot/db/schema";
import { getRouterParam, type H3Event, HTTPError } from "nitro/h3";
import { z } from "zod";

const roleSchema = z.enum(MODEL_ROLES);

/** The model role in the route (/api/settings/models/<role>), or 400. */
export function modelRole(event: H3Event) {
  const role = roleSchema.safeParse(getRouterParam(event, "role"));
  if (!role.success) throw new HTTPError({ status: 400, statusText: "Unknown model role" });
  return role.data;
}

export const profileInput = z
  .object({
    provider: z.enum(MODEL_PROVIDERS),
    model: z.string().trim().min(1).max(200),
    vendor: z.enum(DIRECT_VENDORS).nullish(),
    byokAlias: z.string().trim().max(100).nullish(),
    /** Plaintext key, only for direct_byok. Omit to keep the stored key. */
    apiKey: z.string().trim().max(500).nullish(),
    maxOutputTokens: z.number().int().min(1).max(200_000).nullish(),
    /** How many tokens the model takes in: chosen for an own server, else what the maker says. */
    contextTokens: z.number().int().min(2_048).max(10_000_000).nullish(),
    inputUsdPerMtok: z.number().min(0).max(10_000).nullish(),
    outputUsdPerMtok: z.number().min(0).max(10_000).nullish(),
  })
  .superRefine((v, ctx) => {
    if (v.provider === "gateway_byok" && !v.byokAlias) {
      ctx.addIssue({ code: "custom", path: ["byokAlias"], message: "Required for Gateway BYOK" });
    }
    if (v.provider === "direct_byok" && !v.vendor) {
      ctx.addIssue({ code: "custom", path: ["vendor"], message: "Required for direct BYOK" });
    }
  });

export type ProfileInput = z.infer<typeof profileInput>;
