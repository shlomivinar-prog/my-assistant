// Where modules keep their data. Two interchangeable drivers with the same two functions:
// - SupabaseStorage (storage-supabase.ts): the cloud - used when the Supabase keys are in .env
// - LocalFileStorage (below): JSON files in data/ - used for tests, or if Supabase isn't set up
// Modules never know which one they're using.

import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';

export interface Storage {
  get<T>(key: string, fallback: T): Promise<T>;
  set(key: string, value: unknown): Promise<void>;
}

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_');

export class LocalFileStorage implements Storage {
  #dir: string;
  constructor(dir: string) {
    this.#dir = dir;
  }

  async get<T>(key: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await readFile(join(this.#dir, `${safe(key)}.json`), 'utf8')) as T;
    } catch {
      return fallback;
    }
  }

  async set(key: string, value: unknown): Promise<void> {
    await mkdir(this.#dir, { recursive: true });
    const file = join(this.#dir, `${safe(key)}.json`);
    // Write to a temp file first, then swap - so a crash mid-write can't corrupt data.
    await writeFile(file + '.tmp', JSON.stringify(value, null, 2));
    await rename(file + '.tmp', file);
  }
}

/** Gives a module its own private corner of the storage. */
export function scopedStorage(base: Storage, moduleName: string): Storage {
  const prefix = `${safe(moduleName)}__`;
  return {
    get: (key, fallback) => base.get(prefix + key, fallback),
    set: (key, value) => base.set(prefix + key, value),
  };
}
