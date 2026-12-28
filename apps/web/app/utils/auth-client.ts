import { passkeyClient } from "@better-auth/passkey/client";
import { createAuthClient } from "better-auth/vue";

/** Browser-side better-auth client (same origin, /api/auth). */
export const authClient = createAuthClient({
  basePath: "/api/auth",
  plugins: [passkeyClient()],
});
