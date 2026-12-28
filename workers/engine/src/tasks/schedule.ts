/**
 * Schedules for tasks the owner sets up ("every weekday at 08:00", "tomorrow at 17:00").
 *
 * Recurring schedules use Think's scheduled-task phrases, which Think itself arms and fires, so
 * this module only checks and normalises them and works out the next run for display. One-off
 * times are absolute instants, armed with the Agents SDK's `schedule(Date)`.
 */

export const MIN_INTERVAL_MINUTES = 15;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
type Day = (typeof DAYS)[number];

export type Repeat =
  | { kind: "interval"; schedule: string; minutes: number }
  | { kind: "wall-clock"; schedule: string; days: Day[]; hour: number; minute: number };

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const REPEAT_HELP =
  'Use one of: "every 30 minutes", "every 2 hours", "every day at 08:00", "every weekday at 07:30", "every week on monday,thursday at 18:00".';

function dayFrom(word: string): Day | null {
  const w = word.trim().toLowerCase();
  if (w.length < 3) return null;
  return DAYS.find((d) => d.startsWith(w)) ?? null;
}

function timeFrom(text: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : null;
}

const hhmm = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

/** Check a recurring schedule and put it in the exact form Think expects. */
export function parseRepeat(input: string): ParseResult<Repeat> {
  const text = input.trim().toLowerCase().replace(/\s+/g, " ");

  const interval = /^every (\d+) (minute|minutes|hour|hours)$/.exec(text);
  if (interval) {
    const n = Number(interval[1]);
    const minutes = interval[2]!.startsWith("hour") ? n * 60 : n;
    if (minutes < MIN_INTERVAL_MINUTES) return { ok: false, error: `Repeat at most every ${MIN_INTERVAL_MINUTES} minutes.` };
    if (minutes > 7 * 24 * 60) return { ok: false, error: 'For a week or more, use "every week on <day> at HH:MM".' };
    const schedule = minutes % 60 === 0 ? `every ${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `every ${minutes} minutes`;
    return { ok: true, value: { kind: "interval", schedule, minutes } };
  }

  const daily = /^every (day|weekday) at (\S+)$/.exec(text);
  const weekly = /^every week on (.+) at (\S+)$/.exec(text);
  const match = daily ?? weekly;
  if (!match) return { ok: false, error: `I can't read "${input}" as a schedule. ${REPEAT_HELP}` };
  const time = timeFrom(match[2]!);
  if (!time) return { ok: false, error: `"${match[2]}" isn't a 24-hour time like 08:00.` };

  let days: Day[];
  let head: string;
  if (daily) {
    days = daily[1] === "day" ? [...DAYS] : ["monday", "tuesday", "wednesday", "thursday", "friday"];
    head = `every ${daily[1]}`;
  } else {
    const parsed = weekly![1]!.split(/,|\band\b/).map((w) => w.trim()).filter(Boolean).map(dayFrom);
    if (!parsed.length || parsed.some((d) => !d)) return { ok: false, error: `"${weekly![1]}" isn't a list of weekdays.` };
    days = DAYS.filter((d) => parsed.includes(d));
    head = `every week on ${days.join(",")}`;
  }
  return { ok: true, value: { kind: "wall-clock", schedule: `${head} at ${hhmm(time.hour, time.minute)}`, days, ...time } };
}

/** Whether the runtime knows this IANA timezone. */
export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock fields of an instant in a timezone. */
function zoned(instant: number, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "long",
  }).formatToParts(new Date(instant));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    second: Number(get("second")),
    weekday: get("weekday").toLowerCase() as Day,
  };
}

/** Milliseconds the timezone is ahead of UTC at an instant. */
function offset(instant: number, tz: string): number {
  const z = zoned(instant, tz);
  return Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute, z.second) - Math.floor(instant / 1000) * 1000;
}

/** The instant a local wall-clock time happens in a timezone (DST gaps move forward). */
export function zonedToInstant(year: number, month: number, day: number, hour: number, minute: number, tz: string): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - offset(guess, tz);
  const second = guess - offset(first, tz);
  return second;
}

/** The coming `hour`:00 in the timezone when it is still before that hour there today, else null. */
export function laterThisMorning(hour: number, tz: string, now: number): number | null {
  const today = zoned(now, tz);
  if (today.hour >= hour) return null;
  return zonedToInstant(today.year, today.month, today.day, hour, 0, tz);
}

/** The next time a recurring schedule fires after `from` (for display; Think does the firing). */
export function nextRun(repeat: Repeat, tz: string, from: number, anchor = from): number {
  if (repeat.kind === "interval") {
    const step = repeat.minutes * 60_000;
    const n = Math.max(1, Math.ceil((from - anchor + 1) / step));
    return anchor + n * step;
  }
  const today = zoned(from, tz);
  for (let i = 0; i <= 7; i++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const at = zonedToInstant(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), repeat.hour, repeat.minute, tz);
    if (at > from && repeat.days.includes(zoned(at, tz).weekday)) return at;
  }
  throw new Error("No run within a week"); // unreachable: every schedule names at least one day
}

/**
 * A one-off time: an ISO timestamp with a zone ("2026-12-24T17:00:00Z", "...+01:00"), or a local
 * date and time ("2026-12-24T17:00", "2026-12-24 17:00") read in the owner's timezone.
 */
export function parseOnce(input: string, tz: string, now = Date.now()): ParseResult<number> {
  const text = input.trim().replace(" ", "T");
  let at: number;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) {
    at = Date.parse(text);
  } else {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/.exec(text);
    at = m ? zonedToInstant(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), tz) : Number.NaN;
  }
  if (Number.isNaN(at)) return { ok: false, error: `"${input}" isn't a date and time like 2026-12-24T17:00.` };
  if (at < now + 30_000) return { ok: false, error: "That time has already passed." };
  if (at > now + 366 * 24 * 60 * 60 * 1000) return { ok: false, error: "That is more than a year away." };
  return { ok: true, value: at };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Thursday 24 December 2026, 17:00" in the timezone (built by hand: ICU output differs by runtime). */
export function formatLocal(instant: number, tz: string): string {
  const z = zoned(instant, tz);
  const weekday = z.weekday.charAt(0).toUpperCase() + z.weekday.slice(1);
  return `${weekday} ${z.day} ${MONTHS[z.month - 1]} ${z.year}, ${hhmm(z.hour, z.minute)}`;
}
