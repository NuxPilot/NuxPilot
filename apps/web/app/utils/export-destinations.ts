type Destinations = { email: boolean; telegram: boolean };
const cache = new Map<string, { at: number; value: Promise<Destinations> }>();

/** One "where can exports be sent" request per user per minute, shared by every Export menu. */
export function cachedDestinations(userId: string, load: () => Promise<Destinations>): Promise<Destinations> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const value = load().catch((err) => {
    cache.delete(userId);
    throw err;
  });
  cache.set(userId, { at: Date.now(), value });
  return value;
}

/** Drop the cached answer (after linking an account or connecting a channel). */
export function forgetDestinations(userId: string) {
  cache.delete(userId);
}
