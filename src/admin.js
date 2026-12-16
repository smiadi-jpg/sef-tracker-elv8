// Admin & editor API. Editors manage tracking data; only admins manage members.
import { body, fail, json, nowIso, str, url, uid, parseJson, setting, setSetting } from './util.js';
import { runSync, sourceStatus, mergeClub } from './sync.js';
import { permsOf, PAGES } from './auth.js';

const audit = (env, user, action, ref = '') =>
  env.DB.prepare('INSERT INTO audit(at,user_id,action,ref) VALUES(?,?,?,?)').bind(nowIso(), user.id, action, ref).run();

const list = (v, max = 30) => (Array.isArray(v) ? v : String(v || '').split(/[\n,]/)).map(s => String(s).trim()).filter(Boolean).slice(0, max);
const date = v => { v = str(v, 10); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail(422, 'bad_date'); return v; };
const one = (v, opts, d) => (opts.includes(v) ? v : d);
const int = v => (v === '' || v == null ? null : Number.isInteger(+v) && +v >= 0 ? +v : fail(422, 'bad_number'));

// Field definitions per entity: [column, parser]
const ENTITIES = {
  clubs: {
    table: 'clubs', prefix: 'c_',
    fields: {
      name: v => str(v, 100, true), ar: v => str(v, 100), logo: url, tier: v => one(+v, [1, 2, 3], 3),
      status: v => one(v, ['auto', 'active', 'inactive', 'unknown'], 'auto'),
      active: v => (v === false || v === 0 || v === '0' ? 0 : 1),
      aliases: v => JSON.stringify(list(v, 40)), links: v => JSON.stringify(list(v, 12).map(url)),
      ids: v => JSON.stringify(typeof v === 'object' && v ? v : parseJson(v, {})),
    },
  },
  players: {
    table: 'players', prefix: 'p_',
    fields: {
      handle: v => str(v, 60, true), name: v => str(v, 120), ar: v => str(v, 120), club_id: v => str(v, 40) || null,
      game: v => str(v, 30), role: v => str(v, 40), nationality: v => str(v, 2).toUpperCase(), photo: url,
      active: v => (v === false || v === 0 || v === '0' ? 0 : 1), links: v => JSON.stringify(list(v, 12).map(url)),
    },
  },
  tournaments: {
    table: 'tournaments', prefix: 't_', lock: true,
    fields: {
      name: v => str(v, 200, true), ar: v => str(v, 200), game: v => str(v, 30), tier: v => str(v, 30),
      start_date: date, end_date: date, venue: v => str(v, 160), prize: v => str(v, 60), format: v => str(v, 300),
      stream: url, logo: url, image: url, description: v => str(v, 3000), source_url: url,
      status: v => one(v, ['upcoming', 'live', 'done'], 'upcoming'),
      standings: v => JSON.stringify((Array.isArray(v) ? v : []).slice(0, 128).map(r => ({
        rank: int(r.rank), name: str(r.name, 100, true), club_id: str(r.club_id, 40) || null, points: str(r.points, 20), kills: str(r.kills, 20),
      }))),
    },
  },
  matches: {
    table: 'matches', prefix: 'm_', lock: true,
    fields: {
      tournament_id: v => str(v, 40) || null, game: v => str(v, 30), at: v => { v = str(v, 30, true); if (isNaN(Date.parse(v))) fail(422, 'bad_date'); return new Date(v).toISOString(); },
      status: v => one(v, ['upcoming', 'live', 'done', 'postponed', 'cancelled'], 'upcoming'),
      a_name: v => str(v, 100, true), a_club: v => str(v, 40) || null, a_logo: url,
      b_name: v => str(v, 100, true), b_club: v => str(v, 40) || null, b_logo: url,
      sa: int, sb: int, best_of: int, stage: v => str(v, 100), stream: url, source_url: url,
    },
  },
  achievements: {
    table: 'achievements', prefix: 'a_', lock: true,
    fields: {
      club_id: v => str(v, 40) || null, player_id: v => str(v, 40) || null, tournament_id: v => str(v, 40) || null,
      title: v => str(v, 200, true), game: v => str(v, 30), placement: v => str(v, 20), prize: v => str(v, 60),
      date: v => date(v) || fail(422, 'required'), source_url: url,
    },
  },
};

async function save(env, user, kind, id, input) {
  const E = ENTITIES[kind];
  const row = {};
  for (const [k, parse] of Object.entries(E.fields)) if (k in input) row[k] = parse(input[k]);
  if (E.lock) row.locked = input.locked === false ? 0 : 1; // admin edits are protected from sync
  row.updated = nowIso();
  if (id) {
    const cols = Object.keys(row);
    const r = await env.DB.prepare(`UPDATE ${E.table} SET ${cols.map(c => `${c}=?`).join(',')} WHERE id=?`).bind(...cols.map(c => row[c]), id).run();
    if (!r.meta.changes) fail(404, 'not_found');
  } else {
    for (const [k, parse] of Object.entries(E.fields)) if (!(k in row)) row[k] = parse(undefined);
    id = uid(E.prefix);
    if (kind === 'tournaments' || kind === 'matches' || kind === 'achievements') row.source = 'manual';
    const cols = ['id', ...Object.keys(row)];
    await env.DB.prepare(`INSERT INTO ${E.table}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).bind(id, ...Object.values(row)).run();
  }
  if (kind === 'matches' && row.tournament_id) {
    for (const c of [row.a_club, row.b_club]) if (c) await env.DB.prepare('INSERT OR IGNORE INTO tournament_clubs(tournament_id,club_id) VALUES(?,?)').bind(row.tournament_id, c).run();
  }
  if (kind === 'achievements' && row.tournament_id && row.club_id) {
    await env.DB.prepare(`INSERT INTO tournament_clubs(tournament_id,club_id,placement,prize) VALUES(?,?,?,?)
      ON CONFLICT DO UPDATE SET placement=excluded.placement, prize=excluded.prize`).bind(row.tournament_id, row.club_id, row.placement || '', row.prize || '').run();
  }
  await audit(env, user, `${id ? 'save' : 'create'}:${kind}`, id);
  return id;
}

export async function handleAdmin(req, env, path, user, ctx) {
  const isAdmin = user.role === 'admin';
  if (!isAdmin && !permsOf(user).edit) fail(403, 'forbidden');
  let m;

  // ----- members (admin only)
  if (path === '/api/admin/users') {
    if (!isAdmin) fail(403, 'forbidden');
    const { results } = await env.DB.prepare('SELECT id,email,name,org,role,state,perms,created,last_seen FROM users ORDER BY CASE state WHEN \'pending\' THEN 0 ELSE 1 END, created DESC').all();
    return json({ users: results.map(u => ({ ...u, perms: permsOf(u) })), pages: PAGES });
  }
  if ((m = path.match(/^\/api\/admin\/users\/([\w-]+)$/)) && req.method === 'POST') {
    if (!isAdmin) fail(403, 'forbidden');
    const b = await body(req, 2000);
    if (m[1] === user.id) fail(422, 'cannot_change_self');
    const state = one(b.state, ['active', 'rejected', 'disabled', 'pending'], null);
    const role = one(b.role, ['viewer', 'editor', 'admin'], null);
    if (b.delete) { await env.DB.prepare('DELETE FROM users WHERE id=?').bind(m[1]).run(); }
    else {
      const perms = b.perms && typeof b.perms === 'object'
        ? JSON.stringify({ pages: (Array.isArray(b.perms.pages) ? b.perms.pages : []).filter(x => PAGES.includes(x)), edit: !!b.perms.edit }) : null;
      await env.DB.prepare('UPDATE users SET state=COALESCE(?,state), role=COALESCE(?,role), perms=COALESCE(?,perms) WHERE id=?').bind(state, role, perms, m[1]).run();
      if (state && state !== 'active') await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(m[1]).run();
    }
    await audit(env, user, 'user:' + JSON.stringify(b).slice(0, 80), m[1]);
    return json({ ok: true });
  }

  // ----- sources & sync
  if (path === '/api/admin/sources') {
    const { results: log } = await env.DB.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 60').all();
    const { results: tracked } = await env.DB.prepare('SELECT * FROM tracked ORDER BY created DESC').all();
    return json({ sources: sourceStatus(env), log, tracked, paused: await setting(env.DB, 'sync_paused', false) });
  }
  if (path === '/api/admin/sync' && req.method === 'POST') {
    const b = await body(req, 500);
    if ('paused' in b) { await setSetting(env.DB, 'sync_paused', !!b.paused); return json({ ok: true }); }
    const res = await runSync(env, { force: true, only: b.only ? str(b.only, 40) : null });
    await audit(env, user, 'sync');
    return json({ results: res });
  }
  if (path === '/api/admin/tracked' && req.method === 'POST') {
    const b = await body(req, 2000);
    const id = str(b.id, 200, true);
    if (!/^(faceit:[0-9a-f-]{36}|startgg:tournament\/[\w-]+)$/.test(id)) fail(422, 'bad_tracking_id');
    await env.DB.prepare('INSERT OR REPLACE INTO tracked(id,label,game,created) VALUES(?,?,?,?)').bind(id, str(b.label, 120), str(b.game, 30), nowIso()).run();
    return json({ ok: true });
  }
  if ((m = path.match(/^\/api\/admin\/tracked\/(.+)$/)) && req.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM tracked WHERE id=?').bind(decodeURIComponent(m[1])).run();
    return json({ ok: true });
  }

  // ----- raw records for the editor forms
  if ((m = path.match(/^\/api\/admin\/(clubs|players|tournaments|matches|achievements)(?:\/([\w-]+))?$/))) {
    const [, kind, id] = m;
    const T = ENTITIES[kind].table;
    if (req.method === 'GET') {
      if (id) { const r = await env.DB.prepare(`SELECT * FROM ${T} WHERE id=?`).bind(id).first(); if (!r) fail(404, 'not_found'); return json({ item: r }); }
      const order = { matches: 'at DESC', achievements: 'date DESC', tournaments: 'start_date DESC' }[kind] || 'name';
      const col = kind === 'players' ? 'handle' : kind === 'achievements' ? 'title' : kind === 'matches' ? "a_name || ' ' || b_name" : 'name';
      const s = new URL(req.url).searchParams.get('q');
      const { results } = await env.DB.prepare(`SELECT * FROM ${T} ${s ? `WHERE ${col} LIKE ?` : ''} ORDER BY ${order === 'name' && kind === 'players' ? 'handle' : order} LIMIT 300`)
        .bind(...(s ? [`%${s}%`] : [])).all();
      return json({ items: results });
    }
    if (req.method === 'POST' || req.method === 'PUT') {
      const b = await body(req);
      const saved = await save(env, user, kind, id, b);
      if (kind === 'players' && b.startgg !== undefined) { // start.gg profile: "https://www.start.gg/user/89defdf1" or just "89defdf1"
        const sg = str(b.startgg, 200).replace(/^.*\/user\//, '').replace(/[^\w-].*$/, '');
        await env.DB.prepare(`UPDATE players SET ids=${sg ? "json_set(COALESCE(NULLIF(ids,''),'{}'),'$.startgg',?)" : "json_remove(COALESCE(NULLIF(ids,''),'{}'),'$.startgg')"} WHERE id=?`)
          .bind(...(sg ? [sg] : []), saved).run();
      }
      return json({ ok: true, id: saved });
    }
    if (req.method === 'DELETE' && id) {
      await env.DB.prepare(`DELETE FROM ${T} WHERE id=?`).bind(id).run();
      await audit(env, user, `delete:${kind}`, id);
      return json({ ok: true });
    }
  }

  if ((m = path.match(/^\/api\/admin\/clubs\/([\w-]+)\/merge$/)) && req.method === 'POST') {
    const b = await body(req, 500);
    if (!(await mergeClub(env, m[1], str(b.into, 40, true)))) fail(404, 'not_found');
    await audit(env, user, 'merge:club', `${m[1]}>${b.into}`);
    return json({ ok: true });
  }
  if ((m = path.match(/^\/api\/admin\/tournaments\/([\w-]+)\/clubs$/)) && req.method === 'POST') {
    const b = await body(req, 4000);
    const club = str(b.club_id, 40, true);
    if (b.remove) await env.DB.prepare('DELETE FROM tournament_clubs WHERE tournament_id=? AND club_id=?').bind(m[1], club).run();
    else await env.DB.prepare(`INSERT INTO tournament_clubs(tournament_id,club_id,placement,prize,roster) VALUES(?,?,?,?,?)
      ON CONFLICT DO UPDATE SET placement=excluded.placement,prize=excluded.prize,roster=excluded.roster`)
      .bind(m[1], club, str(b.placement, 20), str(b.prize, 60), JSON.stringify(list(b.roster, 20))).run();
    return json({ ok: true });
  }

  return null;
}
