// SEF Tracker × elv8 — Cloudflare Worker entry
import { json, HttpError } from './util.js';
import { handleAuth, currentUser, permsOf } from './auth.js';
import { handleApi } from './api.js';
import { handleAdmin } from './admin.js';
import { runSync } from './sync.js';

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

// Same-origin image proxy so club/tournament logos from other sites load reliably and get cached at the edge.
async function image(req, env, ctx, user) {
  if (!user) return new Response('', { status: 401 });
  const target = new URL(req.url).searchParams.get('u') || '';
  let u; try { u = new URL(target); } catch { return new Response('', { status: 400 }); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return new Response('', { status: 400 });
  const cache = caches.default;
  const key = new Request(`https://img-cache.internal/${encodeURIComponent(u.href)}`);
  const hit = await cache.match(key);
  if (hit) return hit;
  let r;
  try { r = await fetch(u.href, { headers: { 'user-agent': 'Mozilla/5.0 (SEF-Tracker image cache)', accept: 'image/*' }, cf: { cacheTtl: 86400 } }); }
  catch { return new Response('', { status: 502 }); }
  const type = r.headers.get('content-type') || '';
  const len = +r.headers.get('content-length') || 0;
  if (!r.ok || !/^image\//.test(type) || len > 4e6) return new Response('', { status: 404 });
  const out = new Response(r.body, {
    headers: { 'content-type': type, 'cache-control': 'private, max-age=604800', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", ...SECURITY },
  });
  ctx.waitUntil(cache.put(key, out.clone()));
  return out;
}

async function route(req, env, ctx) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path.startsWith('/data/')) return new Response('Not found', { status: 404 }); // snapshot is read by the Worker only
  if (path.startsWith('/api/') || path === '/img') {
    // CSRF: state-changing calls must come from our own pages
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.get('origin');
      if (origin && origin !== url.origin) return json({ error: 'bad_origin' }, 403);
    }
    const auth = await handleAuth(req, env, path);
    if (auth) return auth;
    const user = await currentUser(req, env);
    if (path === '/img') return image(req, env, ctx, user?.state === 'active' ? user : null);
    if (path === '/api/pulse' && req.method === 'POST') return json({ ok: true }); // legacy GitHub workflow — harmless
    if (!user) return json({ error: 'signin' }, 401);
    if (user.state !== 'active') return json({ error: 'pending_approval' }, 403);
    const perms = permsOf(user);
    const need = [['/api/overview', ['matches', 'calendar', 'office']], ['/api/matches', ['matches', 'calendar', 'office']], ['/api/tournaments', ['tournaments']],
      ['/api/clubs', ['clubs', 'office']], ['/api/players', ['players', 'clubs']], ['/api/achievements', ['achievements', 'office']], ['/api/office', ['office']]].find(([pre]) => path.startsWith(pre));
    if (need && !need[1].some(p => perms.pages.includes(p))) return json({ error: 'forbidden' }, 403);
    if (path.startsWith('/api/admin/')) {
      const r = await handleAdmin(req, env, path, user, ctx);
      if (r) return r;
    } else {
      const r = await handleApi(req, env, path, user);
      if (r) return r;
    }
    return json({ error: 'not_found' }, 404);
  }
  // Static front-end (SPA): unknown paths fall back to index.html via assets config
  return env.ASSETS.fetch(req);
}

export default {
  async fetch(req, env, ctx) {
    try {
      const res = await route(req, env, ctx);
      const h = new Headers(res.headers);
      for (const [k, v] of Object.entries(SECURITY)) if (!h.has(k)) h.set(k, v);
      return new Response(res.body, { status: res.status, headers: h });
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code }, e.status);
      console.error(e);
      return json({ error: 'server_error' }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    // pause switch: settings.paused = '1' stops all syncing (one read, no writes)
    const paused = await env.DB.prepare("SELECT value FROM settings WHERE key='paused'").first().catch(() => null);
    if (paused?.value === '1') return;
    ctx.waitUntil(runSync(env).then(r => r.length && console.log(JSON.stringify(r))));
  },
};
