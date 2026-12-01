// Starting point. `npm start` runs this file.

import { join } from 'node:path';
import { ROOT } from './config.ts';
import { EventBus } from './events.ts';
import { LocalFileStorage } from './storage.ts';
import { BillingGuard } from './billing.ts';
import { ModuleLoader } from './module-loader.ts';
import { startServer } from './server.ts';
import { Agent } from './agent.ts';
import { scopedStorage, type Storage } from './storage.ts';
import { SupabaseStorage } from './storage-supabase.ts';
import { Auth } from './auth.ts';

const bus = new EventBus();
// Storage: Supabase (cloud) when its keys are in .env, otherwise local files.
// STORAGE=local forces local files; DATA_DIR picks the folder (tests use both, so they never touch real data).
const local = new LocalFileStorage(process.env.DATA_DIR ?? join(ROOT, 'data'));
let storage: Storage = local;
if (process.env.STORAGE !== 'local' && process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY) {
  const cloud = new SupabaseStorage(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, local);
  try {
    await cloud.check();
    storage = cloud;
    console.log('[storage] using Supabase (cloud)');
  } catch (err) {
    // Don't silently fall back: writing locally while you think it's in the cloud would split your data.
    console.error('[storage] Supabase is set up in .env but not reachable:', (err as Error).message);
    console.error('[storage] Fix it (did you run supabase/schema.sql?), or start with STORAGE=local.');
    process.exit(1);
  }
} else {
  console.log('[storage] using local files in data/');
}
const billing = new BillingGuard(bus);
const loader = new ModuleLoader(bus, storage);

// The "masters". Each has a personality file in config/agents/ and a model role in config/models.json.
// Mark gets added here in a later phase.
const agents = new Map<string, Agent>();
agents.set('vanessa', new Agent('vanessa', 'vanessa', loader, billing, scopedStorage(storage, 'agents')));

if (!process.env.ANTHROPIC_API_KEY) console.warn('[core] ANTHROPIC_API_KEY is missing in .env - chat will not work.');

// Login. Online (HOST is not this PC only) the app refuses to start without a password.
const host = process.env.HOST ?? '127.0.0.1';
const auth = new Auth(process.env.APP_PASSWORD);
const localOnly = host === '127.0.0.1' || host === 'localhost' || host === '::1';
if (!auth.enabled && !localOnly) {
  console.error('[core] APP_PASSWORD is not set. Refusing to go online without a login.');
  process.exit(1);
}
if (auth.enabled && process.env.APP_PASSWORD!.length < 10) {
  console.warn('[core] APP_PASSWORD is short - use at least 10 characters.');
}

await loader.startAll();
const server = startServer(loader, billing, agents, auth, Number(process.env.PORT ?? 3000), host);

// Ctrl + C -> stop every module cleanly, then exit.
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log('\n[core] shutting down...');
  await loader.stopAll();
  server.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// A bug in one module should never take the whole app down.
process.on('unhandledRejection', (err) => console.error('[core] unhandled error (app keeps running):', err));
