// Starting point. `npm start` runs this file.

import { join } from 'node:path';
import { ROOT } from './config.ts';
import { EventBus } from './events.ts';
import { LocalFileStorage } from './storage.ts';
import { BillingGuard } from './billing.ts';
import { ModuleLoader } from './module-loader.ts';
import { startServer } from './server.ts';
import { Agent } from './agent.ts';
import { scopedStorage } from './storage.ts';

const bus = new EventBus();
// DATA_DIR lets tests use a separate folder so they never touch your real data.
const storage = new LocalFileStorage(process.env.DATA_DIR ?? join(ROOT, 'data'));
const billing = new BillingGuard(bus);
const loader = new ModuleLoader(bus, storage);

// The "masters". Each has a personality file in config/agents/ and a model role in config/models.json.
// Mark gets added here in a later phase.
const agents = new Map<string, Agent>();
agents.set('vanessa', new Agent('vanessa', 'vanessa', loader, billing, scopedStorage(storage, 'agents')));

if (!process.env.ANTHROPIC_API_KEY) console.warn('[core] ANTHROPIC_API_KEY is missing in .env - chat will not work.');

await loader.startAll();
const server = startServer(loader, billing, agents, Number(process.env.PORT ?? 3000));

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
