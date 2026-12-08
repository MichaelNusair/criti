/**
 * criti's local server: the engine behind every front end.
 *
 * Binds to 127.0.0.1. Every /api route needs the token in `$CRITI_HOME/token`,
 * sent as `x-criti-token`; the page receives it in the URL fragment, which
 * browsers never send to a server. The token matters even on localhost: this
 * server starts Claude Code on whatever PR it is given, and any web page you
 * visit can send requests to localhost.
 *
 * All page URLs are relative, so the app also works behind a path prefix, such as
 * code-server's `/proxy/<port>/`.
 *
 * A hosted server with accounts uses the same app: it passes `authenticate`, which
 * turns a request into that account's own engine (or null), and `auth`, which
 * tells the page how to sign in. Every route below then acts on that engine only.
 */
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { ROOT, critiHome } from './paths.js';
import { createEngine, publicView, SessionError } from './sessions.js';
import { TargetError } from './target.js';
import { mintVoice, voiceProvider, NO_VOICE, VoiceError, VOICES } from './voice.js';

const STATIC = {
  '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/client.js': 'client.js', '/style.css': 'style.css',
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

export async function loadToken() {
  const file = join(critiHome(), 'token');
  try {
    const t = (await readFile(file, 'utf8')).trim();
    if (t.length >= 32) return t;
  } catch { /* first run */ }
  await mkdir(critiHome(), { recursive: true, mode: 0o700 });
  const t = randomBytes(24).toString('base64url');
  await writeFile(file, `${t}\n`, { mode: 0o600 });
  return t;
}

function same(a, b) {
  const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

async function body(req, limit = 64 * 1024) {
  let size = 0; const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new SessionError('Request too large.', 413);
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new SessionError('Request body is not JSON.'); }
}

/**
 * The request handler.
 *
 * Locally: `engine` and `token`. With accounts: `authenticate(req)`, resolving to
 * `{ engine, account?, mint?, limits?, hidePaths? }` for a signed-in caller or
 * null, and `auth` (`{ kind, signIn }`), which `/api/health` hands the page so it
 * can offer a sign-in link instead of asking for a token.
 */
export function createApp({
  engine, token, authenticate, auth = { kind: 'token' },
  brainInfo, provider = () => voiceProvider(), mint = mintVoice, voiceCheck = { ok: true },
}) {
  authenticate ||= (req) => (same(req.headers['x-criti-token'], token) ? { engine } : null);
  const locked = auth.kind === 'token'
    ? 'Missing or wrong criti token. Open the link criti printed when it started.'
    : 'You are signed out. Sign in again.';
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://local');
    const path = url.pathname;
    const origin = req.headers.origin || '';
    const headers = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
    // The extension is the one cross-origin caller; it still has to present the token.
    if (/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) {
      Object.assign(headers, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'content-type, x-criti-token',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE',
        'Access-Control-Allow-Credentials': 'true',
        Vary: 'Origin',
      });
    }
    const send = (status, data) => {
      res.writeHead(status, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };

    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, headers); res.end(); return; }

      if (!path.startsWith('/api/')) {
        const file = STATIC[path];
        if (!file || req.method !== 'GET') { send(404, { error: 'Not found.' }); return; }
        const text = await readFile(join(ROOT, 'web', file));
        res.writeHead(200, { ...headers, 'Content-Type': TYPES[extname(file)], 'Cache-Control': 'no-cache' });
        res.end(text);
        return;
      }

      if (path === '/api/health') { send(200, { ok: true, auth }); return; }
      const ctx = await authenticate(req);
      if (!ctx) { send(401, { error: locked }); return; }
      const { engine } = ctx;
      const view = (s) => {
        const v = publicView(s);
        return ctx.hidePaths ? { ...v, verdictPath: null } : v;
      };

      if (path === '/api/status' && req.method === 'GET') {
        const p = provider();
        const profile = await engine.profile();
        send(200, {
          brain: brainInfo,
          voice: p && voiceCheck.ok ? { configured: true, provider: p.kind, model: p.model, voices: VOICES }
            : { configured: false, reason: p ? voiceCheck.reason : NO_VOICE },
          profile: { interviews: profile.history.length },
          account: ctx.account || null,
          limits: ctx.limits || null,
        });
        return;
      }

      if (path === '/api/profile') {
        if (req.method === 'GET') { send(200, await engine.profile()); return; }
        if (req.method === 'DELETE') { await engine.clearProfile(); send(200, { cleared: true }); return; }
      }

      if (path === '/api/sessions') {
        if (req.method === 'GET') { send(200, (await engine.list()).map((v) => (ctx.hidePaths ? { ...v, verdictPath: null } : v))); return; }
        if (req.method === 'POST') {
          const { target } = await body(req);
          send(201, view(await engine.create(target)));
          return;
        }
      }

      const m = path.match(/^\/api\/sessions\/([a-z0-9]{12})(?:\/([a-z]+))?$/);
      if (m) {
        const [, id, action] = m;
        if (!action && req.method === 'GET') { send(200, view(await engine.get(id))); return; }
        if (action === 'scores' && req.method === 'GET') {
          const s = await engine.get(id);
          send(200, { stage: s.notes?.stage || null, scores: s.notes?.scores || null });
          return;
        }
        if (req.method === 'POST') {
          const b = await body(req);
          if (action === 'open') { send(200, await engine.open(id)); return; }
          if (action === 'answer') { send(200, await engine.answer(id, b.text)); return; }
          if (action === 'command') { send(200, await engine.command(id, String(b.cmd || ''))); return; }
          if (action === 'spoke') { await engine.spoke(id, b.text); send(200, { ok: true }); return; }
          if (action === 'finish') { send(200, view(await engine.finish(id))); return; }
          if (action === 'voice') {
            const s = await engine.get(id);
            const mode = b.mode === 'debrief' ? 'debrief' : 'interview';
            if (mode === 'debrief' && s.status !== 'done') throw new SessionError('The debrief comes after the verdict.', 409);
            if (mode === 'interview' && !['ready', 'interviewing'].includes(s.status)) throw new SessionError(`This session is ${s.status}.`, 409);
            send(200, await (ctx.mint || mint)(s, { mode, voice: b.voice }));
            return;
          }
        }
      }

      send(404, { error: 'Not found.' });
    } catch (err) {
      const status = err instanceof SessionError || err instanceof VoiceError ? err.status
        : err instanceof TargetError ? 400 : 500;
      if (status >= 500) console.error('criti:', err);
      send(status, { error: err.message || 'Something went wrong.' });
    }
  };
}

export async function startServer({ port = 8787, host = '127.0.0.1', brain, engine, voiceCheck } = {}) {
  const token = await loadToken();
  engine ||= createEngine({ brain });
  const server = createServer(createApp({ engine, token, voiceCheck, brainInfo: { provider: brain.config.provider, model: brain.config.model } }));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return { server, token, port: server.address().port };
}
