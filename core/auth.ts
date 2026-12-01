// Login protection for the app.
//
// - You set one password: APP_PASSWORD (in .env on the PC, and in Railway's variables online).
// - After logging in, the browser keeps a signed cookie for 90 days, so your phone stays logged in.
// - Changing APP_PASSWORD logs out every device (the cookie signature depends on it).
// - Too many wrong passwords -> that address is locked out for 15 minutes.
// - On your own PC with no APP_PASSWORD set, the app stays open (only your PC can reach it).
//   Online, the app refuses to start without a password.

import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

const COOKIE = 'session';
const MAX_AGE_S = 90 * 24 * 3600;
const PUBLIC_PATHS = new Set([
  '/login.html',
  '/privacy.html',
  '/styles.css',
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/sw.js',
  '/api/login',
  '/api/health',
]);

const hash = (s: string) => createHash('sha256').update(s, 'utf8').digest();

export class Auth {
  #password: string | undefined;
  #key: Buffer | undefined;
  #fails = new Map<string, { count: number; first: number; until: number }>();

  constructor(password: string | undefined) {
    this.#password = password || undefined;
    this.#key = this.#password ? hash(`session-key:${this.#password}`) : undefined;
  }

  get enabled(): boolean {
    return !!this.#password;
  }

  isPublic(path: string): boolean {
    return PUBLIC_PATHS.has(path);
  }

  #sign(expires: number): string {
    return createHmac('sha256', this.#key!).update(String(expires)).digest('base64url');
  }

  /** Does this request carry a valid login cookie? */
  isLoggedIn(req: IncomingMessage): boolean {
    if (!this.enabled) return true;
    const raw = (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
    if (!raw) return false;
    const [exp, sig] = raw.slice(COOKIE.length + 1).split('.');
    const expires = Number(exp);
    if (!expires || expires < Date.now() / 1000 || !sig) return false;
    const good = Buffer.from(this.#sign(expires));
    const given = Buffer.from(sig);
    return good.length === given.length && timingSafeEqual(good, given);
  }

  #clientId(req: IncomingMessage): string {
    // Railway puts the real visitor address first in x-forwarded-for.
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    return fwd || req.socket.remoteAddress || 'unknown';
  }

  /** Check a password. Returns the Set-Cookie header on success, or an error message. */
  login(req: IncomingMessage, password: unknown): { cookie?: string; error?: string } {
    if (!this.enabled) return { cookie: undefined };
    const id = this.#clientId(req);
    const f = this.#fails.get(id);
    if (f && f.until > Date.now()) {
      return { error: `Too many wrong passwords. Try again in ${Math.ceil((f.until - Date.now()) / 60000)} minutes.` };
    }
    const ok = timingSafeEqual(hash(String(password ?? '')), hash(this.#password!));
    if (!ok) {
      // Count wrong attempts within a 15-minute window; the 5th one locks this address for 15 minutes.
      const inWindow = f && Date.now() - f.first < 15 * 60_000;
      const count = (inWindow ? f.count : 0) + 1;
      const first = inWindow ? f.first : Date.now();
      this.#fails.set(id, { count, first, until: count >= 5 ? Date.now() + 15 * 60_000 : 0 });
      return { error: 'Wrong password.' };
    }
    this.#fails.delete(id);
    const expires = Math.floor(Date.now() / 1000) + MAX_AGE_S;
    const https = req.headers['x-forwarded-proto'] === 'https';
    const cookie = `${COOKIE}=${expires}.${this.#sign(expires)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_S}${https ? '; Secure' : ''}`;
    return { cookie };
  }

  logoutCookie(): string {
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }
}
