// Google module: gives Vanessa Gmail, Drive and Calendar tools.
// Connect once with the "Connect Google" button in the app.
//
// Approval rules:
// - reading/searching email, files and calendar: runs freely
// - saving an email DRAFT, adding an event to your own calendar: runs freely (nothing leaves your account)
// - SENDING an email: always waits for your Approve

import type { AssistantModule, ModuleContext, ToolDefinition } from '../../core/types.ts';
import { GoogleAuth } from './auth.ts';
import { Gmail } from './gmail.ts';
import { Drive } from './drive.ts';
import { Calendar } from './calendar.ts';

let ctx: ModuleContext;
let auth: GoogleAuth;
let gmail: Gmail;
let drive: Drive;
let calendar: Calendar;

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const page = (title: string, msg: string) => `<!doctype html><html dir="auto"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 16px;text-align:center}
a{display:inline-block;margin-top:16px;padding:10px 16px;background:#1f2a44;color:#fff;border-radius:8px;text-decoration:none}</style>
</head><body><h2>${title}</h2><p>${msg}</p><a href="/">Back to the app</a></body></html>`;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const tools: ToolDefinition[] = [
  {
    name: 'gmail_search',
    description:
      'Search the user\'s Gmail. Uses Gmail search syntax, e.g. "is:unread", "from:dan newer_than:7d", "subject:invoice". Returns sender, subject, date and a short snippet.',
    input_schema: obj({ query: { type: 'string' }, max: { type: 'integer', description: '1-25, default 10' } }, ['query']),
    run: (i: { query: string; max?: number }) => gmail.search(i.query, i.max),
  },
  {
    name: 'gmail_read',
    description: 'Read the full text of one email, by the id from gmail_search.',
    input_schema: obj({ id: { type: 'string' } }, ['id']),
    run: (i: { id: string }) => gmail.read(i.id),
  },
  {
    name: 'gmail_draft',
    description: 'Save an email as a DRAFT in Gmail (not sent). Good for "prepare a reply".',
    input_schema: obj({ to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } }, ['to', 'subject', 'body']),
    run: (i: { to: string; subject: string; body: string }) => gmail.createDraft(i.to, i.subject, i.body),
  },
  {
    name: 'gmail_send',
    description: 'Send an email from the user\'s Gmail. Show the user the full text before sending.',
    needsApproval: true,
    input_schema: obj({ to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } }, ['to', 'subject', 'body']),
    run: (i: { to: string; subject: string; body: string }) => gmail.send(i.to, i.subject, i.body),
  },
  {
    name: 'drive_search',
    description: 'Search the user\'s Google Drive by file name and content.',
    input_schema: obj({ text: { type: 'string' }, max: { type: 'integer', description: '1-25, default 10' } }, ['text']),
    run: (i: { text: string; max?: number }) => drive.search(i.text, i.max),
  },
  {
    name: 'drive_read',
    description: 'Read a Drive file (Google Docs, Sheets, Slides, or text files), by the id from drive_search.',
    input_schema: obj({ id: { type: 'string' } }, ['id']),
    run: (i: { id: string }) => drive.read(i.id),
  },
  {
    name: 'calendar_upcoming',
    description: "List the user's upcoming calendar events (Israel time).",
    input_schema: obj({ days: { type: 'integer', description: 'How many days ahead, default 7' } }),
    run: (i: { days?: number }) => calendar.upcoming(i.days),
  },
  {
    name: 'calendar_add',
    description:
      'Add an event to the user\'s own Google Calendar. Times are Israel time, format "2026-12-02T09:00"; for all-day use "2026-12-02". End defaults to one hour after start.',
    input_schema: obj(
      {
        title: { type: 'string' },
        start: { type: 'string' },
        end: { type: 'string' },
        description: { type: 'string' },
        location: { type: 'string' },
      },
      ['title', 'start'],
    ),
    run: (i: { title: string; start: string; end?: string; description?: string; location?: string }) =>
      calendar.create(i.title, i.start, i.end, i.description, i.location),
  },
];

const mod: AssistantModule = {
  tools,

  start(c) {
    ctx = c;
    auth = new GoogleAuth(ctx.storage);
    gmail = new Gmail(auth, Number(ctx.settings.maxEmailChars ?? 8000));
    drive = new Drive(auth, Number(ctx.settings.maxFileChars ?? 15000));
    calendar = new Calendar(auth);

    // When the reminders module creates a reminder, also put it on the calendar
    // (if Google is connected and the setting is on). No direct link between the modules - just the event.
    if (ctx.settings.addRemindersToCalendar !== false) {
      ctx.bus.on('reminder.created', async (r: { text: string; dueAt: string; repeat: string }) => {
        if (!(await auth.status()).connected) return;
        const start = new Date(r.dueAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
        const end = new Date(Date.parse(r.dueAt) + 15 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
        const note = r.repeat !== 'none' ? ` (repeats ${r.repeat}; only the first one is on the calendar)` : '';
        await calendar.create(`⏰ ${r.text}`, start, end, `Reminder set with Vanessa${note}`);
        ctx.log('reminder added to calendar');
      });
    }

    ctx.route('GET', 'status', async () => ({ body: await auth.status() }));
    ctx.route('GET', 'auth/start', () => ({ redirect: auth.startUrl() }));
    ctx.route('GET', 'auth/callback', async (r) => {
      try {
        const email = await auth.handleCallback(r.query);
        ctx.log('connected');
        await ctx.bus.emit('google.connected', {});
        return { html: page('Google connected ✓', `Vanessa can now use ${escapeHtml(email)}.`) };
      } catch (err) {
        return { status: 400, html: page('Google connection failed', escapeHtml(String((err as Error).message))) };
      }
    });
    ctx.route('POST', 'disconnect', async () => {
      await auth.disconnect();
      ctx.log('disconnected');
      return { body: await auth.status() };
    });
  },
};

export default mod;
