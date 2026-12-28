import { createDb, schema } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { defineHandler } from "nitro/h3";
import { requireOwner } from "../../../utils/session";

/** The shared context blocks: "instructions" (owner-written), "memory" (about the owner) and "notes" (the assistant's own). */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const rows = await createDb(env.DB).query.memoryBlocks.findMany({ where: eq(schema.memoryBlocks.userId, userId) });
  const get = (label: string) => rows.find((r) => r.label === label);
  return Object.fromEntries(
    ["instructions", "memory", "notes"].map((label) => {
      const r = get(label);
      return [label, { content: r?.content ?? "", updatedBy: r?.updatedBy ?? null, updatedAt: r?.updatedAt ?? null }];
    }),
  );
});
