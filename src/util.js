// Shared helpers
export const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
export const uid = (p = '') => p + crypto.randomUUID().replace(/-/g, '').slice(0, 12);

export class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export const fail = (status, code) => { throw new HttpError(status, code); };

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export async function body(req, max = 200_000) {
  const len = +req.headers.get('content-length') || 0;
  if (len > max) fail(413, 'too_large');
  const text = await req.text();
  if (text.length > max) fail(413, 'too_large');
  try { return text ? JSON.parse(text) : {}; } catch { fail(400, 'bad_json'); }
}

export function str(v, max = 200, required = false) {
  if (v == null) v = '';
  if (typeof v === 'number') v = String(v);
  if (typeof v !== 'string') fail(422, 'invalid');
  v = v.trim();
  if (required && !v) fail(422, 'required');
  if (v.length > max) fail(422, 'too_long');
  return v;
}

export function url(v) {
  v = str(v, 600);
  if (!v) return '';
  // our own files (/logos/x.png, /players/y.jpg) are allowed as plain paths
  if (/^\/(?!\/)[\w\-./%]+$/.test(v) && !v.includes('..')) return v;
  let u; try { u = new URL(v); } catch { fail(422, 'bad_url'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') fail(422, 'bad_url');
  return u.href;
}

export const parseJson = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

// Normalise a team name for matching: "Team Falcons" -> "falcons", "AlQadsiah Esports" -> "alqadsiah"
const STOP = /\b(team|esports?|e-sports?|gaming|club|fc|gg|clan|sa|ksa)\b/g;
export function norm(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[._\-]/g, ' ')
    .replace(STOP, ' ')
    .replace(/[^a-z0-9؀-ۿ]+/g, '');
}

// "2026-12-15 17:00:00" (UTC) or unix seconds or ISO -> ISO UTC
export function toIso(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number') return new Date(v * (v < 1e12 ? 1000 : 1)).toISOString().replace(/\.\d{3}Z$/, 'Z');
  let s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) s = s.replace(' ', 'T') + 'Z';
  const d = new Date(s);
  return isNaN(d) ? '' : d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export const dayIso = (d = new Date()) => d.toISOString().slice(0, 10);
export const addDays = (n, d = new Date()) => new Date(d.getTime() + n * 864e5);

export async function sha256(text) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

export function randomToken(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map(x => x.toString(16).padStart(2, '0')).join('');
}

// Fetch JSON with timeout and a clear error
export async function getJson(u, opts = {}, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(u, { ...opts, signal: ctrl.signal });
    if (!r.ok) throw new Error(`${new URL(u).host} ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

export async function setting(db, key, def = null) {
  const r = await db.prepare('SELECT value FROM settings WHERE key=?').bind(key).first();
  return r ? parseJson(r.value, def) : def;
}
export async function setSetting(db, key, value) {
  await db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .bind(key, JSON.stringify(value)).run();
}
