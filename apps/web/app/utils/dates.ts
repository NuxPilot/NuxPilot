/**
 * Dates as the browser's language writes them. Without a language given, Chrome uses its own
 * default instead, which is often US English on a UK browser.
 */
const language = () => (import.meta.client ? navigator.language : undefined);
type When = number | string | Date;

/** "just now", "5 min ago", "3 h ago", then the date. */
export function ago(ts: number | null | undefined): string {
  if (!ts) return "never";
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return dayOnly(ts);
}

/** Date and time, to the second. */
export const dateTime = (ts: When) => new Date(ts).toLocaleString(language());

/** Date and time in a sentence, e.g. "25 Dec 2026, 17:41". */
export const shortDateTime = (ts: When) => new Date(ts).toLocaleString(language(), { dateStyle: "medium", timeStyle: "short" });

/** The date in figures, e.g. "25/12/2026". */
export const dayOnly = (ts: When) => new Date(ts).toLocaleDateString(language());

/** The date alone, e.g. "25 Dec 2026". */
export const shortDate = (ts: When) => new Date(ts).toLocaleDateString(language(), { dateStyle: "medium" });

/** The date written out, e.g. "25 December 2026". */
export const longDate = (ts: When) => new Date(ts).toLocaleDateString(language(), { dateStyle: "long" });

/** "25 Dec". */
export const dayMonth = (ts: When) => new Date(ts).toLocaleDateString(language(), { day: "numeric", month: "short" });

/** "17:41". */
export const timeOnly = (ts: When) => new Date(ts).toLocaleTimeString(language(), { hour: "2-digit", minute: "2-digit" });
