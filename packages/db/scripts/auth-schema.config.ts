// Used only by `pnpm run auth:schema` to generate src/schema/auth.ts with the better-auth CLI.
// Keep plugins in sync with apps/web/server/utils/auth.ts, except apiKey(): the app has its own
// access_keys, and the plugin stays here only so its empty `apikey` table isn't dropped.
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { passkey } from "@better-auth/passkey";
import { apiKey } from "@better-auth/api-key";

export const auth = betterAuth({
  database: drizzleAdapter({} as never, { provider: "sqlite" }),
  emailAndPassword: { enabled: true },
  plugins: [passkey(), apiKey()],
});
