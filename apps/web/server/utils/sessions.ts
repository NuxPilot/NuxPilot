import { schema, writeAudit, type Database } from "@nuxpilot/db";
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { engine } from "./engine";

export interface SessionView {
  id: string;
  /** "Chrome on Windows". */
  device: string;
  createdAt: number;
  /** Refreshed at most once a day while in use. */
  usedAt: number;
  current: boolean;
}

const first = (ua: string, names: [RegExp, string][]) => names.find(([re]) => re.test(ua))?.[1];

/** What a browser calls itself, in words. */
export function deviceName(userAgent: string | null): string {
  const ua = userAgent ?? "";
  const browser = first(ua, [[/Edg(e|A|iOS)?\//, "Edge"], [/OPR\//, "Opera"], [/SamsungBrowser\//, "Samsung Internet"], [/Firefox\/|FxiOS\//, "Firefox"], [/Chrome\/|CriOS\//, "Chrome"], [/Safari\//, "Safari"]]);
  const system = first(ua, [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Windows"], [/CrOS/, "ChromeOS"], [/Mac OS X|Macintosh/, "Mac"], [/Linux/, "Linux"]]);
  return browser && system ? `${browser} on ${system}` : (browser ?? system ?? "Unknown device");
}

/** Where the owner is signed in, this device first. Never the session tokens. */
export async function listSessions(db: Database, userId: string, currentId: string): Promise<SessionView[]> {
  const rows = await db.query.session.findMany({
    where: and(eq(schema.session.userId, userId), gt(schema.session.expiresAt, new Date())),
    orderBy: desc(schema.session.updatedAt),
    columns: { id: true, userAgent: true, createdAt: true, updatedAt: true },
  });
  return rows
    .map((r) => ({ id: r.id, device: deviceName(r.userAgent), createdAt: r.createdAt.getTime(), usedAt: r.updatedAt.getTime(), current: r.id === currentId }))
    .sort((a, b) => Number(b.current) - Number(a.current));
}

/** Sign out one other device, or all of them. Open pages there lose their connection too. */
export async function signOutOthers(db: Database, userId: string, currentId: string, id?: string): Promise<number> {
  const gone = await db
    .delete(schema.session)
    .where(and(eq(schema.session.userId, userId), ne(schema.session.id, currentId), ...(id ? [eq(schema.session.id, id)] : [])))
    .returning({ userAgent: schema.session.userAgent });
  if (gone.length) {
    await writeAudit(db, { userId, action: "session.revoked", detail: { devices: gone.map((g) => deviceName(g.userAgent)) } });
    await dropConnections(userId);
  }
  return gone.length;
}

/** Chats stay connected while a page is open, whatever happens to its sign-in: end them all. This device's come straight back. */
export const dropConnections = (userId: string) =>
  engine.disconnectClients(userId).catch((err: unknown) => console.warn("[auth] connections not closed", String(err)));
