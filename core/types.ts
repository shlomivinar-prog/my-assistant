// The "contract" every module follows. If a module matches these shapes,
// the core can load it, unload it, and hand its tools to Vanessa and Mark.

import type { Bus } from './events.ts';
import type { Storage } from './storage.ts';

/** Something the AI can do, e.g. "add a to-do" or "read an email". */
export interface ToolDefinition {
  name: string;
  /** Plain-language explanation the AI reads to decide when to use it. */
  description: string;
  /** JSON Schema describing the input the tool expects. */
  input_schema: Record<string, unknown>;
  /** true = always ask the user before running (send, delete, pay...). */
  needsApproval?: boolean;
  run: (input: any) => Promise<unknown> | unknown;
}

export interface RouteRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: any;
}
export interface RouteResponse {
  status?: number;
  body?: unknown;
  /** Send the browser to another address (used for logins like Google's). */
  redirect?: string;
  /** Show a small HTML page instead of JSON. */
  html?: string;
}
export type RouteHandler = (req: RouteRequest) => Promise<RouteResponse> | RouteResponse;

/** What the core gives each module when it starts. */
export interface ModuleContext {
  name: string;
  settings: Record<string, unknown>;
  /** Post and listen to events. Never import another module directly. */
  bus: Bus;
  /** Storage that only this module can see. */
  storage: Storage;
  log: (...args: unknown[]) => void;
  /** Register a web address for the app screen: /api/m/<module>/<path> */
  route: (method: string, path: string, handler: RouteHandler) => void;
}

/** What a module's index.ts exports as default. */
export interface AssistantModule {
  tools?: ToolDefinition[];
  start?: (ctx: ModuleContext) => Promise<void> | void;
  stop?: () => Promise<void> | void;
}

/** Contents of a module's module.json file. */
export interface ModuleManifest {
  name: string;
  version: string;
  description: string;
  /** Secrets (from .env) this module needs. Missing = module is skipped, nothing crashes. */
  requiresEnv?: string[];
  defaultSettings?: Record<string, unknown>;
}

export type ModuleStatus = 'running' | 'off' | 'error' | 'missing-keys';
