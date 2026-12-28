import { createDb, schema, writeAudit } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { engine } from "../../../utils/engine";
import { requireOwner } from "../../../utils/session";
import { toolSecretInput } from "../../../utils/tool-secrets";

/** Add or change a tool secret. A new value goes to the engine to be encrypted. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const parsed = toolSecretInput.safeParse(await readBody(event));
  if (!parsed.success) throw new HTTPError({ status: 400, statusText: parsed.error.issues[0]?.message ?? "Invalid secret" });
  const input = parsed.data;
  const db = createDb(env.DB);
  const clash = await db.query.credentials.findFirst({
    where: and(eq(schema.credentials.userId, userId), eq(schema.credentials.name, input.name)),
  });
  if (clash && clash.id !== input.id) throw new HTTPError({ status: 409, statusText: `There is already a secret called ${input.name}` });
  const current = input.id
    ? await db.query.credentials.findFirst({
        where: and(eq(schema.credentials.id, input.id), eq(schema.credentials.userId, userId), eq(schema.credentials.kind, "tool")),
      })
    : undefined;
  if (input.id && !current) throw new HTTPError({ status: 404, statusText: "Secret not found" });
  const meta = {
    headerName: input.headerName ?? current?.headerName ?? "Authorization",
    headerPrefix: input.headerPrefix ?? current?.headerPrefix ?? "",
    allowedHosts: [...new Set(input.allowedHosts)],
  };

  if (input.secret) {
    const saved = await engine.saveCredential({ userId, id: input.id, name: input.name, kind: "tool", secret: input.secret, ...meta });
    return { ok: true, id: saved.id };
  }
  if (!input.id) throw new HTTPError({ status: 400, statusText: "Enter the secret's value" });
  await db
    .update(schema.credentials)
    .set({ name: input.name, headerName: meta.headerName, headerPrefix: meta.headerPrefix, allowedHostsJson: JSON.stringify(meta.allowedHosts), updatedAt: new Date() })
    .where(eq(schema.credentials.id, input.id));
  await writeAudit(db, {
    userId,
    action: "credential.update",
    target: input.id,
    detail: { name: input.name, allowedHosts: meta.allowedHosts },
  });
  return { ok: true, id: input.id };
});
