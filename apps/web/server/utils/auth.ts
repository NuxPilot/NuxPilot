import { passkey } from "@better-auth/passkey";
import { createDb, type Database, schema, SETTINGS, writeAudit } from "@nuxpilot/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

/** The owner's user id, or null before first-run setup. */
export async function getOwnerId(db: Database): Promise<string | null> {
  const row = await db.query.settings.findFirst({ where: eq(schema.settings.key, SETTINGS.ownerUserId) });
  return row ? (JSON.parse(row.valueJson) as string) : null;
}

export const isLocalHost = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

/**
 * The app's public origin. BETTER_AUTH_URL when set; otherwise the request's host, as https unless
 * it is local. Not the request's own scheme: Nuxt's server render calls /api/me in-process as
 * http://<host>/api/me, and an http origin would make better-auth look for the plain cookie name
 * instead of the __Secure- one the browser holds, so every full page load looked signed out.
 */
export function publicOrigin(url: URL, configured?: string): URL {
  if (configured) return new URL(configured);
  return new URL(isLocalHost(url) ? url.origin : `https://${url.host}`);
}

/**
 * better-auth, created per request (D1 bindings and the origin are request-scoped).
 *
 * Owner mode: the first account created becomes the owner and sign-ups close. The schema and
 * agent routing are keyed by user id throughout, so opening invites later is additive.
 */
export function createAuth(request: Request) {
  const origin = publicOrigin(new URL(request.url), env.BETTER_AUTH_URL || undefined);
  const baseURL = origin.origin;
  const db = createDb(env.DB);

  return betterAuth({
    appName: "NuxPilot",
    baseURL,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    emailAndPassword: { enabled: true, minPasswordLength: 12, autoSignIn: true },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    plugins: [passkey({ rpID: origin.hostname, rpName: "NuxPilot", origin: origin.origin })],
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      useSecureCookies: origin.protocol === "https:",
    },
    databaseHooks: {
      user: {
        create: {
          // Defence in depth: the /api/auth route already refuses sign-up once an owner exists.
          before: async () => {
            if (await getOwnerId(db)) throw new APIError("FORBIDDEN", { message: "Sign-ups are closed" });
          },
          after: async (user) => {
            await db
              .insert(schema.settings)
              .values({ key: SETTINGS.ownerUserId, valueJson: JSON.stringify(user.id) })
              .onConflictDoNothing();
            await writeAudit(db, {
              userId: user.id,
              action: "owner.created",
            });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
