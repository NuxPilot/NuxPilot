import { createDb, schema, SETTINGS } from "@nuxpilot/db";
import { eq } from "drizzle-orm";

/** The owner's user id (set by the web app on first sign-up). Messenger traffic is delivered there. */
export async function ownerUserId(env: Env): Promise<string | null> {
  const row = await createDb(env.DB).query.settings.findFirst({
    where: eq(schema.settings.key, SETTINGS.ownerUserId),
  });
  return row ? (JSON.parse(row.valueJson) as string) : null;
}
