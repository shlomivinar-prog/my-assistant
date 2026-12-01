// Google login (OAuth) for this module.
// You log in once; Google gives a long-lived "refresh token" that is stored in
// Supabase (secret-key-only table). Short-lived access tokens are made from it as needed.
// Tokens are never shown to the AI, never logged, and never sent to the app screen.

import { randomBytes } from 'node:crypto';
import type { Storage } from '../../core/storage.ts';

// What Vanessa may access. Kept as small as possible.
export const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly', // read and search email
  'https://www.googleapis.com/auth/gmail.compose', // create drafts and send (sending always needs your approval)
  'https://www.googleapis.com/auth/drive.readonly', // read and search your files
  'https://www.googleapis.com/auth/drive.file', // create files the app makes itself (e.g. nightly backups)
  'https://www.googleapis.com/auth/calendar.events', // read and create calendar events
];

interface Tokens {
  refresh_token: string;
  access_token?: string;
  expires_at?: number; // ms timestamp
  email?: string;
  connected_at: string;
}

export class NotConnectedError extends Error {
  constructor(msg = 'Google is not connected. Ask the user to press "Connect Google" in the app.') {
    super(msg);
  }
}

export class GoogleAuth {
  #storage: Storage;
  #states = new Map<string, number>(); // anti-forgery codes for logins in progress
  #refreshing: Promise<string> | undefined;

  constructor(storage: Storage) {
    this.#storage = storage;
  }

  redirectUri(): string {
    return process.env.GOOGLE_REDIRECT_URI ?? `http://localhost:${process.env.PORT ?? 3000}/auth/google/callback`;
  }

  #load = () => this.#storage.get<Tokens | null>('tokens', null);
  #save = (t: Tokens | null) => this.#storage.set('tokens', t);

  /** The Google page where you log in and approve access. */
  startUrl(): string {
    const state = randomBytes(16).toString('hex');
    this.#states.set(state, Date.now());
    const p = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!,
      redirect_uri: this.redirectUri(),
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline', // gives a refresh token
      prompt: 'consent', // always shows the approval screen, so a refresh token is always returned
      include_granted_scopes: 'true',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
  }

  /** Google sends you back here after you approve. Returns the connected email address. */
  async handleCallback(query: URLSearchParams): Promise<string> {
    const state = query.get('state') ?? '';
    const started = this.#states.get(state);
    this.#states.delete(state);
    if (!started || Date.now() - started > 10 * 60_000) throw new Error('Login link expired or invalid. Please press Connect again.');
    if (query.get('error')) throw new Error(`Google said: ${query.get('error')}`);
    const code = query.get('code');
    if (!code) throw new Error('Google did not return a login code.');

    const tok = await this.#tokenRequest({
      code,
      grant_type: 'authorization_code',
      redirect_uri: this.redirectUri(),
    });
    if (!tok.refresh_token) throw new Error('Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.');
    const tokens: Tokens = {
      refresh_token: tok.refresh_token,
      access_token: tok.access_token,
      expires_at: Date.now() + (tok.expires_in ?? 3600) * 1000,
      connected_at: new Date().toISOString(),
    };
    await this.#save(tokens);
    try {
      const profile = await this.fetchJson<{ emailAddress: string }>('https://gmail.googleapis.com/gmail/v1/users/me/profile');
      tokens.email = profile.emailAddress;
      await this.#save(tokens);
    } catch {
      /* email is only for display */
    }
    return tokens.email ?? 'your Google account';
  }

  async status(): Promise<{ connected: boolean; email?: string; since?: string }> {
    const t = await this.#load();
    return t ? { connected: true, email: t.email, since: t.connected_at } : { connected: false };
  }

  async disconnect(): Promise<void> {
    const t = await this.#load();
    await this.#save(null);
    if (t?.refresh_token) {
      // Tell Google to cancel the access too.
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: t.refresh_token }),
      }).catch(() => undefined);
    }
  }

  async #tokenRequest(params: Record<string, string>): Promise<any> {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID!,
        client_secret: process.env.GOOGLE_CLIENT_SECRET!,
        ...params,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      const err = new Error(`Google login error: ${json.error ?? res.status}`) as Error & { code?: string };
      err.code = json.error;
      throw err;
    }
    return json;
  }

  /** A valid short-lived access token (refreshed automatically). */
  async accessToken(force = false): Promise<string> {
    const t = await this.#load();
    if (!t) throw new NotConnectedError();
    if (!force && t.access_token && (t.expires_at ?? 0) > Date.now() + 60_000) return t.access_token;
    // One refresh at a time, even if several tools ask at once.
    this.#refreshing ??= (async () => {
      try {
        const tok = await this.#tokenRequest({ refresh_token: t.refresh_token, grant_type: 'refresh_token' });
        t.access_token = tok.access_token;
        t.expires_at = Date.now() + (tok.expires_in ?? 3600) * 1000;
        await this.#save(t);
        return t.access_token!;
      } catch (err) {
        if ((err as { code?: string }).code === 'invalid_grant') {
          // Expired or cancelled (in Google's "Testing" mode this happens every 7 days).
          await this.#save(null);
          throw new NotConnectedError('The Google connection expired. Ask the user to press "Connect Google" in the app again.');
        }
        throw err;
      } finally {
        this.#refreshing = undefined;
      }
    })();
    return this.#refreshing;
  }

  /** Call a Google API and get JSON back. Retries once with a fresh token if Google says 401. */
  async fetchJson<T>(url: string, init: RequestInit = {}): Promise<T> {
    const res = await this.#fetch(url, init);
    return (await res.json()) as T;
  }

  async fetchText(url: string): Promise<string> {
    return (await this.#fetch(url, {})).text();
  }

  async #fetch(url: string, init: RequestInit): Promise<Response> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.accessToken(attempt > 0);
      const res = await fetch(url, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` },
      });
      if (res.status === 401 && attempt === 0) continue;
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as any;
        throw new Error(`Google API error ${res.status}: ${j.error?.message ?? res.statusText}`);
      }
      return res;
    }
    throw new Error('Google API: not authorized');
  }
}
