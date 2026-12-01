// Reads and saves the settings files in config/.

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const ROOT = join(import.meta.dirname, '..');
const MODULES_FILE = join(ROOT, 'config', 'modules.json');
const MODELS_FILE = join(ROOT, 'config', 'models.json');

export interface ModuleEntry {
  enabled: boolean;
  settings?: Record<string, unknown>;
}
export interface ModulesConfig {
  modules: Record<string, ModuleEntry>;
}

export async function loadModulesConfig(): Promise<ModulesConfig> {
  const cfg = JSON.parse(await readFile(MODULES_FILE, 'utf8')) as ModulesConfig;
  cfg.modules ??= {};
  return cfg;
}

export async function saveModulesConfig(cfg: ModulesConfig): Promise<void> {
  await writeFile(MODULES_FILE, JSON.stringify(cfg, null, 2) + '\n');
}

/** Which AI model plays which role (Vanessa, Mark, workers...). */
export async function loadModels(): Promise<Record<string, string>> {
  const raw = JSON.parse(await readFile(MODELS_FILE, 'utf8')) as { roles: Record<string, string> };
  return raw.roles;
}
