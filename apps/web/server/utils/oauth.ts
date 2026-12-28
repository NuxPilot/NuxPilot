import { type Database, getOAuthClient, type OAuthClient } from "@nuxpilot/db";

export interface AuthorizeParams {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  scope: string;
}

/**
 * Check an app's sign-in request (the query of /oauth/authorize): a registered app, one of its
 * own redirects, the code flow and PKCE S256. Errors here are shown on the page, never sent to
 * the redirect, because the redirect isn't trusted until it checks out.
 */
export async function checkAuthorize(db: Database, q: Record<string, unknown>): Promise<{ client: OAuthClient; params: AuthorizeParams } | { error: string }> {
  const s = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : "");
  const client = await getOAuthClient(db, s("client_id"));
  if (!client) return { error: "This app isn't registered with NuxPilot. Start connecting again from the app." };
  if (!client.redirectUris.includes(s("redirect_uri"))) return { error: "The app asked to return somewhere it didn't register. Start again from the app." };
  if (s("response_type") !== "code") return { error: "The app asked for a kind of sign-in NuxPilot doesn't offer (response_type must be code)." };
  if (!s("code_challenge") || s("code_challenge_method") !== "S256") return { error: "The app didn't use PKCE (S256), which NuxPilot requires." };
  return { client, params: { clientId: client.id, redirectUri: s("redirect_uri"), codeChallenge: s("code_challenge"), state: s("state"), scope: s("scope") } };
}
