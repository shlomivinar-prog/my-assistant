// Israel time <-> exact moment (UTC), without extra libraries.
// Handles summer/winter time changes automatically.

export const TZ = 'Asia/Jerusalem';

/** How far a time zone is ahead of UTC at a given moment, in ms. */
function offsetAt(ms: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** "2026-12-02T09:00" (Israel wall-clock) -> exact moment. Also accepts strings with Z or +02:00. */
export function israelToDate(local: string): Date {
  const s = String(local ?? '').trim();
  if (/([+-]\d{2}:\d{2}|Z)$/.test(s)) {
    const d = new Date(s);
    if (isNaN(d.getTime())) throw new Error(`Can't understand the time "${s}"`);
    return d;
  }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) throw new Error(`Time must look like 2026-12-02T09:00 (Israel time), got "${s}"`);
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  let utc = guess - offsetAt(guess);
  utc = guess - offsetAt(utc); // second pass: correct around clock changes
  return new Date(utc);
}

/** Exact moment -> readable Israel time, e.g. "Wed 2 Dec, 09:00". */
export function formatIsrael(d: Date | string): string {
  return new Date(d).toLocaleString('en-GB', {
    timeZone: TZ,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Same Israel wall-clock time, N days later (stays 09:00 even across clock changes). */
export function addDaysIsrael(d: Date, days: number): Date {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => Number(p.find((x) => x.type === t)!.value);
  const next = new Date(Date.UTC(get('year'), get('month') - 1, get('day') + days, get('hour'), get('minute')));
  return israelToDate(next.toISOString().slice(0, 16));
}
