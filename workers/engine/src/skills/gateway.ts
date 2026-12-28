import { WorkerEntrypoint } from "cloudflare:workers";
import { credentialAad, open } from "@nuxpilot/crypto";
import { createDb, schema } from "@nuxpilot/db";
import { and, eq, inArray } from "drizzle-orm";

export interface GatewayProps {
  /** The owner whose tool secrets may be injected. */
  userId: string;
  skillId: string;
  allowedHosts: string[];
  /** Names only. Values are looked up and decrypted per request inside the engine. */
  secretNames: string[];
}

const STRIPPED_HEADERS = ["authorization", "cookie", "x-api-key", "proxy-authorization"];
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_REQUEST_BYTES = 1024 * 1024;

/** The whole body, or null once it passes `max` bytes. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (body) {
    for await (const chunk of body) {
      size += chunk.byteLength;
      if (size > max) return null;
      chunks.push(chunk);
    }
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** Passes bytes through and fails the stream once more than `max` have gone by. */
export function capStream(max: number): TransformStream<Uint8Array, Uint8Array> {
  let size = 0;
  return new TransformStream({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > max) controller.error(new Error("Response too large"));
      else controller.enqueue(chunk);
    },
  });
}

/**
 * Egress capability for Skill Forge skills. Runs in the engine (parent) Worker; the skill only
 * holds a stub, so it can never read props, env or secret values.
 */
export class SkillHttpGateway extends WorkerEntrypoint<Env, GatewayProps> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const { allowedHosts, secretNames, skillId } = this.ctx.props;

    if (url.protocol !== "https:" || !allowedHosts.includes(url.hostname)) {
      return new Response(`Blocked by Skill Forge policy: ${url.hostname}`, { status: 403 });
    }

    // Counted as it is read: a skill can leave content-length out.
    const body = request.method === "GET" || request.method === "HEAD" ? undefined : await readCapped(request.body, MAX_REQUEST_BYTES);
    if (body === null) return new Response("Request too large", { status: 413 });
    const headers = new Headers(request.headers);
    for (const h of STRIPPED_HEADERS) headers.delete(h);

    const secret = await this.secretForHost(secretNames, url.hostname);
    if (secret) headers.set(secret.headerName, secret.headerValue);

    console.log(JSON.stringify({ event: "skill_egress", skillId, method: request.method, host: url.hostname }));

    const res = await fetch(url, {
      method: request.method,
      headers,
      body,
      redirect: "manual", // the skill must re-request, which passes through this policy again
      signal: AbortSignal.timeout(15_000),
    });
    const len = Number(res.headers.get("content-length") || 0);
    if (len > MAX_RESPONSE_BYTES) return new Response("Response too large", { status: 502 });
    if (!res.body) return res;
    const out = new Response(res.body.pipeThrough(capStream(MAX_RESPONSE_BYTES)), res);
    out.headers.delete("content-length");
    return out;
  }

  /**
   * The owner's tool secret for this host, decrypted for this request only: it must be named by
   * the skill, be a `tool` credential, and list this host (the skill's allow-list was checked
   * above, so the host is in both). The diagnostics spike keeps its pinned demo secret.
   */
  private async secretForHost(names: string[], host: string): Promise<{ headerName: string; headerValue: string } | null> {
    if (names.includes("SPIKE_SECRET") && host === "httpbin.org" && this.env.SPIKE_SECRET) {
      return { headerName: "X-Spike-Secret", headerValue: this.env.SPIKE_SECRET };
    }
    const { userId } = this.ctx.props;
    const wanted = names.filter((n) => n !== "SPIKE_SECRET");
    if (!userId || !wanted.length) return null;
    const rows = await createDb(this.env.DB)
      .select()
      .from(schema.credentials)
      .where(and(eq(schema.credentials.userId, userId), eq(schema.credentials.kind, "tool"), inArray(schema.credentials.name, wanted)));
    const cred = rows.find((r) => (JSON.parse(r.allowedHostsJson) as string[]).includes(host));
    if (!cred) return null;
    const value = await open(this.env, cred, credentialAad(userId, cred.id));
    return { headerName: cred.headerName || "Authorization", headerValue: `${cred.headerPrefix ?? ""}${value}` };
  }
}
