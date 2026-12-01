// Starting point. `npm start` runs this file.

import { join } from 'node:path';
import { ROOT } from './config.ts';
import { EventBus } from './events.ts';
import { LocalFileStorage } from './storage.ts';
import { BillingGuard } from './billing.ts';
import { ModuleLoader } from './module-loader.ts';
import { startServer } from './server.ts';

const bus = new EventBus();
const storage = new LocalFileStorage(join(ROOT, 'data'));
const billing = new BillingGuard(bus);
const loader = new ModuleLoader(bus, storage);

await loader.startAll();
const server = startServer(loader, billing, Number(process.env.PORT ?? 3000));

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
