// The small web server: shows the app screen and answers the app's requests.
//
//   /                          -> the app screen (apps/pwa)
//   GET  /api/status           -> is everything OK? is AI paused for credit?
//   GET  /api/modules          -> list of modules and their state
//   POST /api/modules/<name>   -> {"enabled": true|false} switch a module on/off
//   ANY  /api/m/<module>/<path> -> handled by that module

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { ROOT, loadModels } from './config.ts';
import type { ModuleLoader } from './module-loader.ts';
import type { BillingGuard } from './billing.ts';
import type { Agent } from './agent.ts';
import type { Auth } from './auth.ts';

const PWA_DIR = join(ROOT, 'apps', 'pwa');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<any> {
  // Collect raw bytes first, then decode once - so Hebrew letters split across chunks stay intact.
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('Request too large');
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export function startServer(
  loader: ModuleLoader,
  billing: BillingGuard,
  agents: Map<string, Agent>,
  auth: Auth,
  port: number,
  host: string,
) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    // Basic browser protections on every response.
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('x-frame-options', 'DENY');
    try {
      // ----- login gate: everything except the login page and a few static files needs a login -----
      if (path === '/api/health') return sendJson(res, 200, { ok: true });
      if (path === '/api/login' && method === 'POST') {
        const result = auth.login(req, (await readBody(req)).password);
        if (result.error) return sendJson(res, 401, { error: result.error });
        if (result.cookie) res.setHeader('set-cookie', result.cookie);
        return sendJson(res, 200, { ok: true });
      }
      if (path === '/api/logout' && method === 'POST') {
        res.setHeader('set-cookie', auth.logoutCookie());
        return sendJson(res, 200, { ok: true });
      }
      if (!auth.isPublic(path) && !auth.isLoggedIn(req)) {
        if (path.startsWith('/api/')) return sendJson(res, 401, { error: 'Please log in' });
        res.writeHead(302, { location: '/login.html' });
        return res.end();
      }

      if (path === '/api/status') {
        return sendJson(res, 200, { ok: true, billing: billing.state, models: await loadModels(), agents: [...agents.keys()] });
      }
      if (path === '/api/billing/resume' && method === 'POST') {
        await billing.resume();
        return sendJson(res, 200, { billing: billing.state });
      }
      // Chat:  GET /api/chat/vanessa  |  POST .../vanessa {text}  |  POST .../vanessa/decision {approve}  |  POST .../vanessa/reset
      const chat = path.match(/^\/api\/chat\/([a-z0-9-]+)(?:\/(decision|reset))?$/);
      if (chat) {
        const agent = agents.get(chat[1]);
        if (!agent) return sendJson(res, 404, { error: `No agent named "${chat[1]}"` });
        if (method === 'GET' && !chat[2]) return sendJson(res, 200, await agent.view());
        if (method === 'POST') {
          const body = await readBody(req);
          if (chat[2] === 'decision') return sendJson(res, 200, await agent.decide(body.approve === true));
          if (chat[2] === 'reset') return sendJson(res, 200, await agent.reset());
          return sendJson(res, 200, await agent.send(body.text));
        }
      }
      if (path === '/api/modules' && method === 'GET') {
        return sendJson(res, 200, await loader.list());
      }
      const toggle = path.match(/^\/api\/modules\/([a-z0-9-]+)$/);
      if (toggle && method === 'POST') {
        const body = await readBody(req);
        await loader.setEnabled(toggle[1], !!body.enabled);
        return sendJson(res, 200, await loader.list());
      }
      // /api/m/<module>/<path>  -> module route "<path>"
      // /auth/<module>/<path>   -> module route "auth/<path>"  (login redirects, e.g. Google)
      const modRoute = path.match(/^\/api\/m\/([a-z0-9-]+)\/(.+)$/);
      const authRoute = path.match(/^\/auth\/([a-z0-9-]+)\/(.+)$/);
      const target = modRoute ? { mod: modRoute[1], sub: modRoute[2] } : authRoute ? { mod: authRoute[1], sub: `auth/${authRoute[2]}` } : null;
      if (target) {
        const handler = loader.route(target.mod, method, target.sub);
        if (!handler) return sendJson(res, 404, { error: 'Module is off or has no such route' });
        const body = method === 'GET' ? {} : await readBody(req);
        const out = await handler({ method, path: target.sub, query: url.searchParams, body });
        if (out.redirect) {
          res.writeHead(302, { location: out.redirect });
          return res.end();
        }
        if (out.html !== undefined) {
          res.writeHead(out.status ?? 200, { 'content-type': 'text/html; charset=utf-8' });
          return res.end(out.html);
        }
        return sendJson(res, out.status ?? 200, out.body ?? null);
      }
      if (path.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });

      // Static files for the app screen. Block "../" tricks that try to read other folders.
      const file = normalize(join(PWA_DIR, path === '/' ? 'index.html' : path));
      if (!file.startsWith(PWA_DIR + sep)) return sendJson(res, 403, { error: 'Forbidden' });
      try {
        const data = await readFile(file);
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
        res.end(data);
      } catch {
        sendJson(res, 404, { error: 'Not found' });
      }
    } catch (err) {
      console.error('[server]', method, path, err);
      sendJson(res, 500, { error: String((err as Error)?.message ?? err) });
    }
  });
  // host 127.0.0.1 = only this PC can reach it. Online (Railway) uses HOST=0.0.0.0.
  server.listen(port, host, () =>
    console.log(`[server] app running at http://localhost:${port}${auth.enabled ? ' (login required)' : ' (no password set - this PC only)'}`),
  );
  return server;
}
