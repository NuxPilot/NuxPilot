import { z } from "zod";

/** A tool secret for Skill Forge scripts: injected by the gateway, only for these hosts. */
export const toolSecretInput = z.object({
  id: z.string().optional(),
  name: z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,63}$/, "Use an UPPER_SNAKE_CASE name, as the skill names it"),
  /** Omit when editing to keep the stored value. */
  secret: z.string().trim().max(8192).optional(),
  headerName: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,64}$/, "Header name: letters, digits and hyphens")
    .optional(),
  /** Omitted: Authorization with no prefix for a new secret, unchanged when editing. */
  headerPrefix: z.string().max(40).optional(),
  allowedHosts: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "Hosts: exact hostnames like api.example.com"),
    )
    .min(1, "Add at least one host it may be sent to")
    .max(10),
});
