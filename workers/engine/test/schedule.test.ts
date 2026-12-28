import { describe, expect, it } from "vitest";
import { formatLocal, laterThisMorning, nextRun, parseOnce, parseRepeat, validTimezone, zonedToInstant } from "../src/tasks/schedule";

const ok = <T>(r: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

describe("recurring schedules", () => {
  it("normalises to the phrases Think accepts", () => {
    expect(ok(parseRepeat("Every  weekday at 8:00")).schedule).toBe("every weekday at 08:00");
    expect(ok(parseRepeat("every day at 23:59")).schedule).toBe("every day at 23:59");
    expect(ok(parseRepeat("every week on Thu, mon at 18:30")).schedule).toBe("every week on monday,thursday at 18:30");
    expect(ok(parseRepeat("every week on monday and friday at 07:00")).schedule).toBe("every week on monday,friday at 07:00");
    expect(ok(parseRepeat("every 90 minutes")).schedule).toBe("every 90 minutes");
    expect(ok(parseRepeat("every 120 minutes")).schedule).toBe("every 2 hours");
    expect(ok(parseRepeat("every 1 hour")).schedule).toBe("every 1 hour");
  });

  it("refuses what it can't read, too often, or bad times", () => {
    expect(parseRepeat("every 5 minutes")).toMatchObject({ ok: false, error: /at most every 15 minutes/ });
    expect(parseRepeat("every day at 25:00")).toMatchObject({ ok: false, error: /24-hour time/ });
    expect(parseRepeat("every week on funday at 10:00")).toMatchObject({ ok: false, error: /weekdays/ });
    expect(parseRepeat("monthly")).toMatchObject({ ok: false, error: /can't read/ });
    expect(parseRepeat("every 200 hours")).toMatchObject({ ok: false, error: /every week on/ });
  });
});

describe("laterThisMorning", () => {
  const at = (iso: string, tz: string) => {
    const r = laterThisMorning(8, tz, Date.parse(iso));
    return r === null ? null : new Date(r).toISOString();
  };
  it("is today's 08:00 in the owner's timezone, until it has passed", () => {
    expect(at("2026-12-28T03:01:00Z", "Europe/London")).toBe("2026-12-28T08:00:00.000Z");
    expect(at("2026-07-01T02:01:00Z", "Europe/London")).toBe("2026-07-01T07:00:00.000Z");
    // 03:01 on the 28th in Auckland is still the 27th in UTC.
    expect(at("2026-12-27T14:01:00Z", "Pacific/Auckland")).toBe("2026-12-27T19:00:00.000Z");
    expect(at("2026-12-28T08:00:00Z", "Europe/London")).toBeNull();
    expect(at("2026-12-28T21:00:00Z", "Europe/London")).toBeNull();
  });
  it("is right on the night the clocks change", () => {
    expect(at("2027-03-28T02:01:00Z", "Europe/London")).toBe("2027-03-28T07:00:00.000Z");
    expect(at("2026-10-25T03:01:00Z", "Europe/London")).toBe("2026-10-25T08:00:00.000Z");
  });
});

describe("timezones", () => {
  it("knows real zones", () => {
    expect(validTimezone("Europe/London")).toBe(true);
    expect(validTimezone("Mars/Olympus")).toBe(false);
  });

  it("converts local times across daylight saving", () => {
    // London is UTC+0 in winter and UTC+1 in summer.
    expect(new Date(zonedToInstant(2026, 12, 24, 17, 0, "Europe/London")).toISOString()).toBe("2026-12-24T17:00:00.000Z");
    expect(new Date(zonedToInstant(2026, 7, 1, 9, 0, "Europe/London")).toISOString()).toBe("2026-07-01T08:00:00.000Z");
    expect(new Date(zonedToInstant(2026, 7, 1, 9, 0, "America/New_York")).toISOString()).toBe("2026-07-01T13:00:00.000Z");
  });

  it("finds the next run of a wall-clock schedule", () => {
    const tz = "Europe/London";
    const weekday = ok(parseRepeat("every weekday at 08:00"));
    // Wednesday 23 Dec 2026, 19:40 → Thursday 08:00.
    const wed = Date.parse("2026-12-23T19:40:00Z");
    expect(new Date(nextRun(weekday, tz, wed)).toISOString()).toBe("2026-12-24T08:00:00.000Z");
    // Friday evening → Monday.
    const fri = Date.parse("2026-12-25T20:00:00Z");
    expect(new Date(nextRun(weekday, tz, fri)).toISOString()).toBe("2026-12-28T08:00:00.000Z");
    // Across the March clock change: Sunday 29 March 2026 is the first BST day.
    const sunday = ok(parseRepeat("every week on sunday at 09:00"));
    expect(new Date(nextRun(sunday, tz, Date.parse("2026-03-28T12:00:00Z"))).toISOString()).toBe("2026-03-29T08:00:00.000Z");
  });

  it("steps intervals from their anchor", () => {
    const every2h = ok(parseRepeat("every 2 hours"));
    const anchor = Date.parse("2026-12-23T10:00:00Z");
    expect(new Date(nextRun(every2h, "UTC", Date.parse("2026-12-23T13:00:00Z"), anchor)).toISOString()).toBe("2026-12-23T14:00:00.000Z");
  });
});

describe("one-off times", () => {
  const now = Date.parse("2026-12-23T19:40:00Z");

  it("reads zoned and local times", () => {
    expect(ok(parseOnce("2026-12-24T17:00:00Z", "Europe/London", now))).toBe(Date.parse("2026-12-24T17:00:00Z"));
    expect(ok(parseOnce("2026-12-24T17:00+01:00", "UTC", now))).toBe(Date.parse("2026-12-24T16:00:00Z"));
    expect(ok(parseOnce("2026-12-24 09:00", "America/New_York", now))).toBe(Date.parse("2026-12-24T14:00:00Z"));
  });

  it("refuses the past, the far future and nonsense", () => {
    expect(parseOnce("2026-12-23T19:00", "UTC", now)).toMatchObject({ ok: false, error: /already passed/ });
    expect(parseOnce("2028-01-01T00:00Z", "UTC", now)).toMatchObject({ ok: false, error: /more than a year/ });
    expect(parseOnce("tomorrow", "UTC", now)).toMatchObject({ ok: false, error: /date and time/ });
  });

  it("formats for people", () => {
    expect(formatLocal(Date.parse("2026-12-24T17:00:00Z"), "Europe/London")).toBe("Thursday 24 December 2026, 17:00");
  });
});
