import { createDb, schema, writeAudit, writeMemoryBlock } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, getRouterParam, HTTPError, readBody } from "nitro/h3";
import { z } from "zod";
import { requireOwner } from "../../../utils/session";

const label = z.enum(["instructions", "memory", "notes"]);
const input = z.object({ content: z.string().max(20_000) });

/** Owner edit of a shared block. Running chats pick it up at their next prompt rebuild. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const l = label.safeParse(getRouterParam(event, "label"));
  const body = input.safeParse(await readBody(event));
  if (!l.success || !body.success) throw new HTTPError({ status: 400, statusText: "Invalid memory block" });
  const db = createDb(env.DB);
  // Memory and notes keep every version (Learned page); instructions are the owner's own text.
  if (l.data === "instructions") {
    const values = { content: body.data.content, updatedBy: "owner", updatedAt: new Date() };
    await db
      .insert(schema.memoryBlocks)
      .values({ userId, label: l.data, ...values })
      .onConflictDoUpdate({ target: [schema.memoryBlocks.userId, schema.memoryBlocks.label], set: values });
  } else if (!(await writeMemoryBlock(db, { userId, label: l.data, content: body.data.content, actor: "owner" }))) {
    return { ok: true };
  }
  await writeAudit(db, {
    userId,
    action: "memory.edit",
    target: l.data,
    detail: { chars: body.data.content.length },
  });
  return { ok: true };
});
