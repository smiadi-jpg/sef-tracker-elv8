import { ensureSeed } from './sync.js';
import { body, fail, json, nowIso, str, uid, sha256, randomToken, setting, setSetting, addDays } from './util.js';

const ITER = 100000; // Workers WebCrypto maximum for PBKDF2
const SESSION_DAYS = 30;
const COOKIE = 'sef_session';

async function pbkdf2(password, saltHex, iter = ITER) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, key, 256);
  return [...new Uint8Array(bits)].map(x => x.toString(16).padStart(2, '0')).join('');
}
export async function hashPassword(password) {
  const salt = randomToken(16);
  return `pbkdf2$${ITER}$${salt}$${await pbkdf2(password, salt)}`;
}
async function verifyPassword(password, stored) {
  const [, iter, salt, hash] = String(stored).split('$');
  if (!salt) return false;
  const h = await pbkdf2(password, salt, +iter);
  if (h.length !== hash.length) return false;
  let d = 0; for (let i = 0; i < h.length; i++) d |= h.charCodeAt(i) ^ hash.charCodeAt(i);
  return d === 0;
}

// Admin e-mails come from the ADMIN_EMAILS variable or the 'admin_emails' row in settings (JSON array)
async function adminEmails(env) {
  const fromDb = (await setting(env.DB, 'admin_emails', [])) || [];
  return [...String(env.ADMIN_EMAILS || '').split(','), ...fromDb].map(s => String(s).trim().toLowerCase()).filter(Boolean);
}

function cookie(token, maxAge) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export async function currentUser(req, env) {
  const m = (req.headers.get('cookie') || '').match(new RegExp(`${COOKIE}=([a-f0-9]{64})`));
  if (!m) return null;
  const hash = await sha256(m[1]);
  const row = await env.DB.prepare(
    `SELECT u.id,u.email,u.name,u.org,u.role,u.state,u.perms,u.last_seen,s.expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=?`
  ).bind(hash).first();
  if (!row || row.expires < nowIso()) return null;
  if (!row.last_seen || Date.now() - Date.parse(row.last_seen) > 5 * 60e3) {
    await env.DB.prepare('UPDATE users SET last_seen=? WHERE id=?').bind(nowIso(), row.id).run();
  }
  return row;
}

async function throttle(env, key) {
  const r = await env.DB.prepare('SELECT count,until FROM login_attempts WHERE key=?').bind(key).first();
  if (r && r.count >= 8 && r.until > nowIso()) fail(429, 'too_many_attempts');
}
async function bump(env, key) {
  const until = new Date(Date.now() + 15 * 60e3).toISOString();
  await env.DB.prepare(`INSERT INTO login_attempts(key,count,until) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN until<? THEN 1 ELSE count+1 END, until=?`)
    .bind(key, until, nowIso(), until).run();
}

async function newSession(env, userId) {
  const token = randomToken(32);
  await env.DB.prepare('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)')
    .bind(await sha256(token), userId, addDays(SESSION_DAYS).toISOString()).run();
  return cookie(token, SESSION_DAYS * 86400);
}

export const PAGES = ['matches', 'calendar', 'tournaments', 'clubs', 'players', 'achievements', 'office'];
export function permsOf(u) {
  if (!u) return { pages: [], edit: false };
  if (u.role === 'admin') return { pages: PAGES, edit: true, admin: true };
  let p = {}; try { p = JSON.parse(u.perms || '{}'); } catch {}
  return { pages: Array.isArray(p.pages) ? p.pages.filter(x => PAGES.includes(x)) : PAGES, edit: p.edit ?? u.role === 'editor', admin: false };
}
const publicUser = u => u && ({ id: u.id, email: u.email, name: u.name, org: u.org, role: u.role, state: u.state, perms: permsOf(u) });

export async function handleAuth(req, env, path) {
  if (path === '/api/auth/signup' && req.method === 'POST') {
    const b = await body(req, 4000);
    const email = str(b.email, 160, true).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(422, 'bad_email');
    const name = str(b.name, 80, true), org = str(b.org, 120);
    const password = str(b.password, 200, true);
    if (password.length < 8) fail(422, 'weak_password');
    const ip = req.headers.get('cf-connecting-ip') || 'x';
    await throttle(env, 'signup:' + ip); await bump(env, 'signup:' + ip);
    if (await env.DB.prepare('SELECT 1 FROM users WHERE email=?').bind(email).first()) fail(409, 'email_taken');

    let role = 'viewer', state = 'pending';
    if ((await adminEmails(env)).includes(email)) {
      // The admin account needs the one-time setup code (stored in D1 settings, or SETUP_CODE secret)
      const code = env.SETUP_CODE || await setting(env.DB, 'setup_code');
      if (!code || str(b.setup, 100) !== code) fail(403, 'setup_code_required');
      role = 'admin'; state = 'active';
      await env.DB.prepare("DELETE FROM settings WHERE key='setup_code'").run();
    }
    const id = uid('u_');
    await env.DB.prepare('INSERT INTO users(id,email,name,org,pass,role,state,created) VALUES(?,?,?,?,?,?,?,?)')
      .bind(id, email, name, org, await hashPassword(password), role, state, nowIso()).run();
    const headers = state === 'active' ? { 'set-cookie': await newSession(env, id) } : {};
    return json({ ok: true, state }, 201, headers);
  }

  if (path === '/api/auth/login' && req.method === 'POST') {
    const b = await body(req, 4000);
    const email = str(b.email, 160, true).toLowerCase();
    const key = 'login:' + email;
    await throttle(env, key);
    const u = await env.DB.prepare('SELECT id,pass,state FROM users WHERE email=?').bind(email).first();
    if (u && u.pass.startsWith('legacy$')) {
      // Account carried over from the first version of the platform: the browser sends the old
      // client-side hash once, we check it, then store the password with the current scheme.
      const legacy = str(b.legacy, 64);
      if (!legacy) fail(401, 'legacy_hash_required');
      const [salt, hash] = u.pass.slice(7).split(':');
      if ((await sha256(salt + legacy)) !== hash) { await bump(env, key); fail(401, 'bad_credentials'); }
      await env.DB.prepare('UPDATE users SET pass=? WHERE id=?').bind(await hashPassword(str(b.password, 200, true)), u.id).run();
    } else if (!u || !(await verifyPassword(str(b.password, 200), u.pass))) { await bump(env, key); fail(401, 'bad_credentials'); }
    await env.DB.prepare('DELETE FROM login_attempts WHERE key=?').bind(key).run();
    if (u.state === 'pending') fail(403, 'pending_approval');
    if (u.state !== 'active') fail(403, 'account_disabled');
    return json({ ok: true }, 200, { 'set-cookie': await newSession(env, u.id) });
  }

  if (path === '/api/auth/logout' && req.method === 'POST') {
    const m = (req.headers.get('cookie') || '').match(new RegExp(`${COOKIE}=([a-f0-9]{64})`));
    if (m) await env.DB.prepare('DELETE FROM sessions WHERE hash=?').bind(await sha256(m[1])).run();
    return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });
  }

  if (path === '/api/me' && req.method === 'POST') {
    const u = await currentUser(req, env); if (!u) fail(401, 'signin');
    const b = await body(req, 2000);
    await env.DB.prepare('UPDATE users SET name=?, org=? WHERE id=?').bind(str(b.name, 80, true), str(b.org ?? u.org, 120), u.id).run();
    return json({ ok: true });
  }
  if (path === '/api/me') {
    await ensureSeed(env);
    const u = await currentUser(req, env);
    return json({ user: publicUser(u), needsSetup: !(await env.DB.prepare("SELECT 1 FROM users WHERE role='admin'").first()) });
  }

  if (path === '/api/auth/password' && req.method === 'POST') {
    const u = await currentUser(req, env); if (!u) fail(401, 'signin');
    const b = await body(req, 4000);
    const row = await env.DB.prepare('SELECT pass FROM users WHERE id=?').bind(u.id).first();
    if (!(await verifyPassword(str(b.current, 200), row.pass))) fail(401, 'bad_credentials');
    const next = str(b.password, 200, true); if (next.length < 8) fail(422, 'weak_password');
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET pass=? WHERE id=?').bind(await hashPassword(next), u.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id),
    ]);
    return json({ ok: true }, 200, { 'set-cookie': await newSession(env, u.id) });
  }
  return null;
}

export { publicUser, setSetting };
