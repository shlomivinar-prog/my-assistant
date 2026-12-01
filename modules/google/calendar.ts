// Google Calendar: list upcoming events and add events to your own calendar.

import type { GoogleAuth } from './auth.ts';

const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const TZ = 'Asia/Jerusalem';

interface GEvent {
  id: string;
  summary?: string;
  location?: string;
  htmlLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

const simplify = (e: GEvent) => ({
  id: e.id,
  title: e.summary ?? '(no title)',
  start: e.start?.dateTime ?? e.start?.date,
  end: e.end?.dateTime ?? e.end?.date,
  location: e.location,
  link: e.htmlLink,
});

const isDateOnly = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const isDateTime = (s: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)?$/.test(s);

export class Calendar {
  #auth: GoogleAuth;
  constructor(auth: GoogleAuth) {
    this.#auth = auth;
  }

  async upcoming(days = 7, max = 20) {
    const now = new Date();
    const p = new URLSearchParams({
      timeMin: now.toISOString(),
      timeMax: new Date(now.getTime() + Math.min(Math.max(days, 1), 60) * 86_400_000).toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: String(Math.min(Math.max(max, 1), 50)),
      timeZone: TZ,
    });
    const r = await this.#auth.fetchJson<{ items: GEvent[] }>(`${API}?${p}`);
    return { timezone: TZ, count: r.items.length, events: r.items.map(simplify) };
  }

  /** start/end: "2026-12-02T09:00" (Israel time) or "2026-12-02" for all-day. */
  async create(title: string, start: string, end?: string, description?: string, location?: string) {
    let s: object, e: object;
    if (isDateOnly(start)) {
      const endDate = end && isDateOnly(end) ? end : new Date(Date.parse(start) + 86_400_000).toISOString().slice(0, 10);
      s = { date: start };
      e = { date: endDate };
    } else if (isDateTime(start)) {
      let endTime = end;
      if ((!endTime || !isDateTime(endTime)) && /([+-]\d{2}:\d{2}|Z)$/.test(start)) {
        // Start has its own time zone: plain one-hour math is safe.
        endTime = new Date(Date.parse(start) + 3_600_000).toISOString();
      } else if (!endTime || !isDateTime(endTime)) {
        // Default: one hour long. Compute on the wall-clock string so time zones don't shift it.
        const [d, t] = start.split('T');
        const [h, m] = t.split(':').map(Number);
        const base = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), h + 1, m));
        endTime = base.toISOString().slice(0, 16);
      }
      s = { dateTime: start.length === 16 ? `${start}:00` : start, timeZone: TZ };
      e = { dateTime: endTime.length === 16 ? `${endTime}:00` : endTime, timeZone: TZ };
    } else {
      throw new Error('start must look like 2026-12-02T09:00 or 2026-12-02');
    }
    const created = await this.#auth.fetchJson<GEvent>(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ summary: title, description, location, start: s, end: e }),
    });
    return { created: true, event: simplify(created) };
  }
}
