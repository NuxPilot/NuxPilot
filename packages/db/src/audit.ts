import type { Database } from "./index";
import * as schema from "./schema";

export interface AuditEntry {
  userId: string;
  /** Who did it. Default: the owner (`user:<userId>`). */
  actor?: string;
  action: string;
  target?: string | null;
  detail?: unknown;
}

/** Record something in the audit log. */
export async function writeAudit(db: Database, e: AuditEntry): Promise<void> {
  await db.insert(schema.auditLog).values({
    id: crypto.randomUUID(),
    userId: e.userId,
    actor: e.actor ?? `user:${e.userId}`,
    action: e.action,
    ...(e.target == null ? {} : { target: e.target }),
    ...(e.detail === undefined ? {} : { detailJson: JSON.stringify(e.detail) }),
  });
}
