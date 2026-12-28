import { createExecutionContext, env } from "cloudflare:test";
import { credentialAad, open } from "@nuxpilot/crypto";
import { createDb, schema } from "@nuxpilot/db";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { EngineApi } from "../../src/rpc/engine-api";

// The RPC the web app calls to store API keys: they must only ever be stored sealed.
const api = () => new EngineApi(createExecutionContext(), env);
const db = () => createDb(env.DB);
const SECRET = "sk-test-0123456789abcdefWXYZ";

describe("EngineApi credentials", () => {
  // Credentials belong to a user (foreign key), as they do once the owner has signed up.
  beforeAll(async () => {
    await db()
      .insert(schema.user)
      .values(["u1", "u2"].map((id) => ({ id, name: id, email: `${id}@nuxpilot.test` })))
      .onConflictDoNothing();
  });

  it("stores a key sealed with AES-GCM, bound to the user and id", async () => {
    const { id, hint } = await api().saveCredential({ userId: "u1", name: "Anthropic", kind: "llm", secret: `  ${SECRET}  ` });
    expect(hint).toBe("…WXYZ");

    const row = await db().query.credentials.findFirst({ where: eq(schema.credentials.id, id) });
    expect(row).toBeDefined();
    // No plaintext anywhere in the stored row.
    expect(JSON.stringify(row)).not.toContain("0123456789abcdef");
    expect(await open(env, row!, credentialAad("u1", id))).toBe(SECRET);
    // Sealed for another user (or id), the ciphertext does not open.
    await expect(open(env, row!, credentialAad("u2", id))).rejects.toThrow();

    const audit = await db().query.auditLog.findMany({ where: eq(schema.auditLog.target, id) });
    expect(audit.map((a) => a.action)).toEqual(["credential.create"]);
    expect(JSON.stringify(audit)).not.toContain("0123456789abcdef");
  });

  it("rotates a key in place and refuses another user's id", async () => {
    const { id } = await api().saveCredential({ userId: "u1", name: "OpenAI", kind: "llm", secret: "first-secret-1111" });
    await api().saveCredential({ userId: "u1", id, name: "OpenAI", kind: "llm", secret: "second-secret-2222" });
    const row = await db().query.credentials.findFirst({ where: eq(schema.credentials.id, id) });
    expect(await open(env, row!, credentialAad("u1", id))).toBe("second-secret-2222");

    await expect(api().saveCredential({ userId: "u2", id, name: "x", kind: "llm", secret: "steal" })).rejects.toThrow(/not found/);
    await expect(api().saveCredential({ userId: "u1", name: "x", kind: "llm", secret: "   " })).rejects.toThrow(/empty/);
  });

  it("deletes only the caller's own key", async () => {
    const { id } = await api().saveCredential({ userId: "u1", name: "Google", kind: "llm", secret: "google-key-3333" });
    await api().deleteCredential("u2", id);
    expect(await db().query.credentials.findFirst({ where: eq(schema.credentials.id, id) })).toBeDefined();
    await api().deleteCredential("u1", id);
    expect(await db().query.credentials.findFirst({ where: eq(schema.credentials.id, id) })).toBeUndefined();
  });

  it("reuses a maker's key for another role as its own copy, and never another maker's", async () => {
    const saved = await api().saveCredential({ userId: "u2", name: "llm:chat", kind: "llm", secret: "deepseek-key-4444" });
    await db().insert(schema.modelProfiles).values({
      id: "u2:chat", userId: "u2", role: "chat", label: "chat", provider: "direct_byok", vendor: "deepseek", model: "deepseek-flash", credentialId: saved.id, active: true,
    });
    expect(await api().reuseVendorKey("u2", { role: "chat", vendor: "deepseek" })).toBe(saved.id);
    expect(await api().reuseVendorKey("u2", { role: "background", vendor: "openai" })).toBeNull();
    expect(await api().reuseVendorKey("u1", { role: "background", vendor: "deepseek" })).toBeNull();

    const copy = await api().reuseVendorKey("u2", { role: "background", vendor: "deepseek" });
    expect(copy).not.toBe(saved.id);
    const row = await db().query.credentials.findFirst({ where: eq(schema.credentials.id, copy!) });
    expect(await open(env, row!, credentialAad("u2", copy!))).toBe("deepseek-key-4444");
    await expect(api().vendorModels("u1", { role: "chat", vendor: "deepseek" })).rejects.toThrow(/Paste an API key/);
  });

  it("reports health", async () => {
    expect(await api().health()).toMatchObject({ ok: true, db: true, credentialsKey: true });
  });
});
