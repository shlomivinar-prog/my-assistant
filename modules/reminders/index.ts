// Reminders module.
//
// - Vanessa adds reminders with a time (Israel time) or "in N minutes".
// - A small clock checks every few seconds. When one is due it posts the event
//   "reminder.due". The app screen shows it (and a desktop/phone notification);
//   later a phone-call module can listen for the same event and call you.
// - Reminders missed while the app was off fire as soon as it starts again.

import { randomUUID } from 'node:crypto';
import type { AssistantModule, ModuleContext } from '../../core/types.ts';
import { israelToDate, formatIsrael, addDaysIsrael } from './time.ts';

type Repeat = 'none' | 'daily' | 'weekly';
interface Reminder {
  id: string;
  text: string;
  dueAt: string; // exact moment (UTC ISO)
  repeat: Repeat;
  status: 'pending' | 'fired' | 'done' | 'cancelled';
  createdAt: string;
  firedAt?: string;
  late?: boolean; // fired after the app was off at the due time
}

let ctx: ModuleContext;
let timer: ReturnType<typeof setInterval> | undefined;
let lock: Promise<unknown> = Promise.resolve();

/** One change at a time, so the clock and Vanessa never overwrite each other's edits. */
function locked<T>(fn: (items: Reminder[]) => Promise<T> | T): Promise<T> {
  const run = async () => {
    const items = await ctx.storage.get<Reminder[]>('items', []);
    const out = await fn(items);
    await ctx.storage.set('items', items);
    return out;
  };
  const next = lock.then(run, run);
  lock = next.catch(() => undefined);
  return next;
}

const view = (r: Reminder) => ({
  id: r.id,
  text: r.text,
  when: formatIsrael(r.dueAt),
  repeat: r.repeat,
  status: r.status,
  ...(r.late ? { late: true } : {}),
});

async function add(text: string, when?: string, inMinutes?: number, repeat: Repeat = 'none') {
  const clean = String(text ?? '').trim();
  if (!clean) throw new Error('A reminder needs some text');
  let due: Date;
  if (typeof inMinutes === 'number' && inMinutes > 0) due = new Date(Date.now() + inMinutes * 60_000);
  else if (when) due = israelToDate(when);
  else throw new Error('Give either "when" (Israel time) or "in_minutes"');
  if (due.getTime() < Date.now() - 60_000) throw new Error(`That time (${formatIsrael(due)}) is in the past`);
  if (!['none', 'daily', 'weekly'].includes(repeat)) repeat = 'none';

  const r: Reminder = { id: randomUUID(), text: clean, dueAt: due.toISOString(), repeat, status: 'pending', createdAt: new Date().toISOString() };
  await locked((items) => void items.push(r));
  await ctx.bus.emit('reminder.created', { id: r.id, text: r.text, dueAt: r.dueAt, repeat: r.repeat });
  return { added: view(r) };
}

async function list(includeFinished = false) {
  return locked((items) =>
    items
      .filter((r) => includeFinished || r.status === 'pending' || r.status === 'fired')
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
      .map(view),
  );
}

async function setStatus(id: string, status: 'done' | 'cancelled') {
  return locked((items) => {
    const r = items.find((x) => x.id === id);
    if (!r) throw new Error('No reminder with that id');
    r.status = status;
    return { [status]: view(r) };
  });
}

async function snooze(id: string, minutes = 10) {
  return locked((items) => {
    const r = items.find((x) => x.id === id);
    if (!r) throw new Error('No reminder with that id');
    r.status = 'pending';
    r.dueAt = new Date(Date.now() + Math.max(1, minutes) * 60_000).toISOString();
    r.late = false;
    return { snoozed: view(r) };
  });
}

/** The clock: fire everything that's due. */
async function tick() {
  const fired = await locked((items) => {
    const now = Date.now();
    const out: Reminder[] = [];
    for (const r of items) {
      if (r.status !== 'pending' || Date.parse(r.dueAt) > now) continue;
      r.late = now - Date.parse(r.dueAt) > 5 * 60_000;
      r.status = 'fired';
      r.firedAt = new Date().toISOString();
      out.push({ ...r });
      // Repeating: schedule the next one as a fresh reminder.
      if (r.repeat !== 'none') {
        let next = addDaysIsrael(new Date(r.dueAt), r.repeat === 'daily' ? 1 : 7);
        while (next.getTime() <= now) next = addDaysIsrael(next, r.repeat === 'daily' ? 1 : 7);
        items.push({ id: randomUUID(), text: r.text, dueAt: next.toISOString(), repeat: r.repeat, status: 'pending', createdAt: r.createdAt });
      }
    }
    // Keep storage small: forget finished reminders after 30 days.
    const cutoff = now - 30 * 86_400_000;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if ((it.status === 'done' || it.status === 'cancelled') && Date.parse(it.dueAt) < cutoff) items.splice(i, 1);
    }
    return out;
  });
  for (const r of fired) {
    ctx.log(`due: "${r.text}"${r.late ? ' (late)' : ''}`);
    await ctx.bus.emit('reminder.due', view(r));
  }
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

const mod: AssistantModule = {
  tools: [
    {
      name: 'reminder_add',
      description:
        'Set a reminder for the user. Use "when" as Israel time "2026-12-02T09:00" (work it out from the time at the start of their message), or "in_minutes" for things like "in 20 minutes". "repeat": none, daily or weekly. The user gets it in the app (and later by phone).',
      input_schema: obj(
        {
          text: { type: 'string', description: 'What to remind about, in the user\'s language' },
          when: { type: 'string' },
          in_minutes: { type: 'number' },
          repeat: { type: 'string', enum: ['none', 'daily', 'weekly'] },
        },
        ['text'],
      ),
      run: (i: { text: string; when?: string; in_minutes?: number; repeat?: Repeat }) => add(i.text, i.when, i.in_minutes, i.repeat),
    },
    {
      name: 'reminder_list',
      description: 'List upcoming reminders (and ones that went off but are not marked done yet).',
      input_schema: obj({ include_finished: { type: 'boolean' } }),
      run: (i: { include_finished?: boolean }) => list(i.include_finished),
    },
    {
      name: 'reminder_cancel',
      description: 'Cancel a reminder by id (from reminder_list).',
      input_schema: obj({ id: { type: 'string' } }, ['id']),
      run: (i: { id: string }) => setStatus(i.id, 'cancelled'),
    },
  ],

  async start(c) {
    ctx = c;
    lock = Promise.resolve();
    const wrap = async (fn: () => Promise<unknown>) => {
      try {
        return { body: await fn() };
      } catch (err) {
        return { status: 400, body: { error: String((err as Error).message) } };
      }
    };
    ctx.route('GET', 'list', () => wrap(() => list()));
    // Reminders that went off and wait for you to press Done / Snooze.
    ctx.route('GET', 'inbox', () => wrap(async () => (await list()).filter((r) => r.status === 'fired')));
    ctx.route('POST', 'done', (r) => wrap(() => setStatus(r.body.id, 'done')));
    ctx.route('POST', 'snooze', (r) => wrap(() => snooze(r.body.id, Number(r.body.minutes ?? 10))));
    ctx.route('POST', 'add', (r) => wrap(() => add(r.body.text, r.body.when, r.body.in_minutes, r.body.repeat)));

    // Only ONE copy of the app should fire reminders. When the online copy runs,
    // set SCHEDULER=off in the PC's .env so reminders don't go off twice.
    if (process.env.SCHEDULER === 'off') {
      ctx.log('clock is off (SCHEDULER=off) - reminders fire from the online copy');
      return;
    }
    const every = Math.max(5, Number(ctx.settings.checkEverySeconds ?? 15)) * 1000;
    await tick(); // catch up on anything missed while the app was off
    timer = setInterval(() => tick().catch((e) => ctx.log('clock error:', (e as Error).message)), every);
  },

  stop() {
    if (timer) clearInterval(timer);
    timer = undefined;
  },
};

export default mod;
