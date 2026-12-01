// Cloud storage in Supabase (Frankfurt). Same two functions as the local storage,
// so no module needs to change.
//
// Moving over is automatic: if something isn't in Supabase yet but exists in the
// old local data/ folder, it's copied up the first time it's read.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Storage } from './storage.ts';

const TABLE = 'kv'; // created by supabase/schema.sql
const MISSING = Symbol('missing');

export class SupabaseStorage implements Storage {
  #db: SupabaseClient;
  #legacy: Storage | undefined;

  constructor(url: string, secretKey: string, legacy?: Storage) {
    // The SECRET key - only ever used here in the backend, never sent to the app screen.
    this.#db = createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
    this.#legacy = legacy;
  }

  async get<T>(key: string, fallback: T): Promise<T> {
    const { data, error } = await this.#db.from(TABLE).select('value').eq('key', key).maybeSingle();
    if (error) throw new Error(`Supabase read failed (${key}): ${error.message}`);
    if (data) return data.value as T;

    // Not in the cloud yet - move it over from the old local folder, if it's there.
    if (this.#legacy) {
      const old = await this.#legacy.get<T | typeof MISSING>(key, MISSING);
      if (old !== MISSING) {
        await this.set(key, old);
        console.log(`[storage] moved "${key}" from the local folder to Supabase`);
        return old as T;
      }
    }
    return fallback;
  }

  async set(key: string, value: unknown): Promise<void> {
    const { error } = await this.#db
      .from(TABLE)
      .upsert({ key, value: value ?? null, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw new Error(`Supabase write failed (${key}): ${error.message}`);
  }

  /** Quick check at startup: is the table there and reachable? */
  async check(): Promise<void> {
    const { error } = await this.#db.from(TABLE).select('key').limit(1);
    if (error) throw new Error(error.message);
  }
}
