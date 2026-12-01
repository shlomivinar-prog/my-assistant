// Push notifications - arrive on your phone/PC even when the app is closed.
//
// - The first time it starts, the module creates its own signing keys ("VAPID")
//   and keeps them in storage (Supabase), so the PC and the online copy share them.
// - Each device that presses "Turn on notifications" is saved as a subscription.
// - It listens for events from other modules:
//     reminder.due    -> "⏰ <reminder>" with Done / Snooze buttons
//     billing.paused  -> "AI paused: credit is empty" (no AI needed to send this)
// - Dead subscriptions (uninstalled app, revoked permission) are removed automatically.

import { createHash } from 'node:crypto';
import { generateVAPIDKeys, sendNotification, type PushSubscription } from 'web-push';
import type { AssistantModule, ModuleContext } from '../../core/types.ts';

interface Vapid {
  publicKey: string;
  privateKey: string;
}
interface Sub {
  id: string; // short hash of the endpoint
  subscription: PushSubscription;
  addedAt: string;
  label?: string;
}
interface Payload {
  title: string;
  body?: string;
  tag?: string;
  url?: string;
  reminderId?: string;
}

let ctx: ModuleContext;
let vapid: Vapid;
let lock: Promise<unknown> = Promise.resolve();

/** Contact address sent with each notification: the app's own web address. */
function contactUrl(): string {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL;
  try {
    if (process.env.GOOGLE_REDIRECT_URI) return new URL(process.env.GOOGLE_REDIRECT_URI).origin; // set on Railway
  } catch {
    /* fall through */
  }
  return 'https://localhost'; // PC only
}

const subId = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

function withSubs<T>(fn: (subs: Sub[]) => T | Promise<T>): Promise<T> {
  const run = async () => {
    const subs = await ctx.storage.get<Sub[]>('subscriptions', []);
    const out = await fn(subs);
    await ctx.storage.set('subscriptions', subs);
    return out;
  };
  const next = lock.then(run, run);
  lock = next.catch(() => undefined);
  return next;
}

/** Send to every subscribed device. Returns how many got it. */
async function pushAll(p: Payload): Promise<{ sent: number; removed: number }> {
  const subs = await ctx.storage.get<Sub[]>('subscriptions', []);
  const dead: string[] = [];
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        await sendNotification(s.subscription, JSON.stringify(p), {
          vapidDetails: {
            subject: contactUrl(),
            publicKey: vapid.publicKey,
            privateKey: vapid.privateKey,
          },
          TTL: 6 * 3600, // keep trying for 6 hours if the phone is offline
          urgency: 'high',
        });
        sent++;
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) dead.push(s.id); // device gone
        else ctx.log('push failed:', code ?? (err as Error).message);
      }
    }),
  );
  if (dead.length) await withSubs((all) => void all.splice(0, all.length, ...all.filter((s) => !dead.includes(s.id))));
  return { sent, removed: dead.length };
}

const mod: AssistantModule = {
  tools: [
    {
      name: 'notify_user',
      description:
        'Send a push notification to the user\'s phone and PC right now (works even when the app is closed). Use for things they asked to be alerted about.',
      input_schema: {
        type: 'object',
        properties: { title: { type: 'string' }, body: { type: 'string' } },
        required: ['title'],
        additionalProperties: false,
      },
      run: async (i: { title: string; body?: string }) => {
        const r = await pushAll({ title: i.title, body: i.body, url: '/' });
        return r.sent ? `Sent to ${r.sent} device(s).` : 'No device has notifications turned on yet.';
      },
    },
  ],

  async start(c) {
    ctx = c;
    lock = Promise.resolve();

    // Signing keys: create once, then reuse forever (changing them would break existing subscriptions).
    const saved = await ctx.storage.get<Vapid | null>('vapid', null);
    if (saved) vapid = saved;
    else {
      vapid = generateVAPIDKeys();
      await ctx.storage.set('vapid', vapid);
      ctx.log('created notification keys');
    }

    if (ctx.settings.notifyReminders !== false) {
      ctx.bus.on('reminder.due', async (r: { id: string; text: string; when: string; late?: boolean }) => {
        const res = await pushAll({
          title: `⏰ ${r.text}`,
          body: r.late ? `${r.when} (missed while offline)` : r.when,
          tag: r.id,
          reminderId: r.id,
          url: '/',
        });
        ctx.log(`reminder pushed to ${res.sent} device(s)`);
      });
    }
    if (ctx.settings.notifyBillingPaused !== false) {
      ctx.bus.on('billing.paused', async () => {
        await pushAll({ title: 'Vanessa is paused', body: 'The API credit is empty. Top up in the Anthropic Console.', tag: 'billing', url: '/' });
      });
    }

    const wrap = async (fn: () => Promise<unknown>) => {
      try {
        return { body: await fn() };
      } catch (err) {
        return { status: 400, body: { error: String((err as Error).message) } };
      }
    };
    // Public key the browser needs to subscribe (not secret).
    ctx.route('GET', 'public-key', () => ({ body: { publicKey: vapid.publicKey } }));
    ctx.route('POST', 'subscribe', (r) =>
      wrap(async () => {
        const s = r.body?.subscription as PushSubscription | undefined;
        if (!s?.endpoint || !s.keys?.p256dh || !s.keys?.auth) throw new Error('Invalid subscription');
        if (!/^https:\/\//.test(s.endpoint)) throw new Error('Invalid push address');
        const id = subId(s.endpoint);
        await withSubs((subs) => {
          const i = subs.findIndex((x) => x.id === id);
          const entry: Sub = { id, subscription: { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } }, addedAt: new Date().toISOString(), label: String(r.body?.label ?? '').slice(0, 60) };
          if (i >= 0) subs[i] = entry;
          else subs.push(entry);
        });
        return { ok: true, id };
      }),
    );
    ctx.route('POST', 'unsubscribe', (r) =>
      wrap(async () => {
        const id = subId(String(r.body?.endpoint ?? ''));
        await withSubs((subs) => void subs.splice(0, subs.length, ...subs.filter((x) => x.id !== id)));
        return { ok: true };
      }),
    );
    ctx.route('GET', 'devices', () => wrap(async () => (await ctx.storage.get<Sub[]>('subscriptions', [])).map((s) => ({ id: s.id, label: s.label, addedAt: s.addedAt }))));
    ctx.route('POST', 'test', () => wrap(() => pushAll({ title: 'Test from Vanessa ✓', body: 'Notifications work on this device.', tag: 'test', url: '/' })));
  },
};

export default mod;
