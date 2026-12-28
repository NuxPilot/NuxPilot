/** A readable message from a $fetch / RPC error. */
export function errorText(e: unknown): string {
  const x = e as { data?: { error?: unknown; message?: unknown; statusText?: unknown }; statusMessage?: unknown; message?: unknown } | null | undefined;
  // The web app's errors carry `error: true`, the engine's a sentence. `message` comes before
  // `statusText`, which loses characters such as "–".
  const found = [x?.data?.error, x?.data?.message, x?.data?.statusText, x?.statusMessage, x?.message].find((t) => typeof t === "string" && t.trim());
  return (found as string | undefined) ?? "Request failed";
}
