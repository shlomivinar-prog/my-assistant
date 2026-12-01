// Finds modules in the modules/ folder, starts the ones switched on in
// config/modules.json, and can switch them on/off while the app is running.
// A module that fails or is missing keys is marked as such - the rest keep working.

import { readdir, readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, loadModulesConfig, saveModulesConfig } from './config.ts';
import { scopedStorage, type Storage } from './storage.ts';
import type { EventBus } from './events.ts';
import type {
  AssistantModule,
  ModuleContext,
  ModuleManifest,
  ModuleStatus,
  RouteHandler,
  ToolDefinition,
} from './types.ts';

const MODULES_DIR = join(ROOT, 'modules');

interface Running {
  mod: AssistantModule;
  manifest: ModuleManifest;
  routes: Map<string, RouteHandler>; // key: "GET list"
}

export interface ModuleInfo {
  name: string;
  description: string;
  version: string;
  enabled: boolean;
  status: ModuleStatus;
  error?: string;
  tools: string[];
}

export class ModuleLoader {
  #running = new Map<string, Running>();
  #problems = new Map<string, { status: ModuleStatus; error: string }>();
  #bus: EventBus;
  #storage: Storage;

  constructor(bus: EventBus, storage: Storage) {
    this.#bus = bus;
    this.#storage = storage;
  }

  /** Module folders on disk. Folders starting with "_" (like _template) are ignored. */
  async discover(): Promise<string[]> {
    const entries = await readdir(MODULES_DIR, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith('_')).map((e) => e.name);
  }

  async #manifest(name: string): Promise<ModuleManifest> {
    return JSON.parse(await readFile(join(MODULES_DIR, name, 'module.json'), 'utf8')) as ModuleManifest;
  }

  async startAll(): Promise<void> {
    const cfg = await loadModulesConfig();
    for (const name of await this.discover()) {
      if (cfg.modules[name]?.enabled) await this.#start(name, cfg.modules[name].settings ?? {});
    }
  }

  async #start(name: string, settings: Record<string, unknown>): Promise<void> {
    if (this.#running.has(name)) return;
    this.#problems.delete(name);
    try {
      const manifest = await this.#manifest(name);
      const missing = (manifest.requiresEnv ?? []).filter((k) => !process.env[k]);
      if (missing.length) {
        this.#problems.set(name, { status: 'missing-keys', error: `Missing in .env: ${missing.join(', ')}` });
        console.warn(`[modules] ${name}: skipped, missing keys: ${missing.join(', ')}`);
        return;
      }
      const file = join(MODULES_DIR, name, 'index.ts');
      await access(file);
      const mod = ((await import(pathToFileURL(file).href)) as { default: AssistantModule }).default;
      const routes = new Map<string, RouteHandler>();
      const ctx: ModuleContext = {
        name,
        settings: { ...(manifest.defaultSettings ?? {}), ...settings },
        bus: {
          on: (event, fn) => this.#bus.on(event, fn, name),
          emit: (event, payload) => this.#bus.emit(event, payload),
        },
        storage: scopedStorage(this.#storage, name),
        log: (...args) => console.log(`[${name}]`, ...args),
        route: (method, path, handler) => routes.set(`${method.toUpperCase()} ${path}`, handler),
      };
      await mod.start?.(ctx);
      this.#running.set(name, { mod, manifest, routes });
      console.log(`[modules] ${name}: running (${mod.tools?.length ?? 0} tools)`);
      await this.#bus.emit('module.started', { name });
    } catch (err) {
      this.#problems.set(name, { status: 'error', error: String((err as Error)?.message ?? err) });
      console.error(`[modules] ${name}: failed to start:`, err);
    }
  }

  async #stop(name: string): Promise<void> {
    const r = this.#running.get(name);
    if (!r) return;
    try {
      await r.mod.stop?.();
    } catch (err) {
      console.error(`[modules] ${name}: error while stopping:`, err);
    }
    this.#bus.removeOwner(name);
    this.#running.delete(name);
    console.log(`[modules] ${name}: stopped`);
    await this.#bus.emit('module.stopped', { name });
  }

  /** Switch a module on or off, and remember the choice in config/modules.json. */
  async setEnabled(name: string, enabled: boolean): Promise<void> {
    if (!(await this.discover()).includes(name)) throw new Error(`No module named "${name}"`);
    const cfg = await loadModulesConfig();
    cfg.modules[name] = { settings: {}, ...cfg.modules[name], enabled };
    await saveModulesConfig(cfg);
    if (enabled) await this.#start(name, cfg.modules[name].settings ?? {});
    else {
      await this.#stop(name);
      this.#problems.delete(name);
    }
  }

  async stopAll(): Promise<void> {
    for (const name of [...this.#running.keys()]) await this.#stop(name);
  }

  /** Every tool from every running module - this is what Vanessa and Mark will be given. */
  tools(): ToolDefinition[] {
    return [...this.#running.values()].flatMap((r) => r.mod.tools ?? []);
  }

  /** Look up one tool by name (only from running modules). */
  tool(name: string): ToolDefinition | undefined {
    return this.tools().find((t) => t.name === name);
  }

  route(moduleName: string, method: string, path: string): RouteHandler | undefined {
    return this.#running.get(moduleName)?.routes.get(`${method.toUpperCase()} ${path}`);
  }

  async list(): Promise<ModuleInfo[]> {
    const cfg = await loadModulesConfig();
    const out: ModuleInfo[] = [];
    for (const name of await this.discover()) {
      let manifest: ModuleManifest | undefined;
      try {
        manifest = await this.#manifest(name);
      } catch {
        /* reported as error below */
      }
      const running = this.#running.get(name);
      const problem = this.#problems.get(name);
      out.push({
        name,
        description: manifest?.description ?? '(module.json missing or broken)',
        version: manifest?.version ?? '?',
        enabled: !!cfg.modules[name]?.enabled,
        status: running ? 'running' : (problem?.status ?? (manifest ? 'off' : 'error')),
        error: problem?.error,
        tools: running?.mod.tools?.map((t) => t.name) ?? [],
      });
    }
    return out;
  }
}
