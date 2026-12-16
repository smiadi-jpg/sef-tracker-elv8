// Read-only API for approved members
import { json, fail, parseJson } from './util.js';
import { GAMES } from './games.js';

const MATCH_COLS = `m.id,m.tournament_id,m.game,m.at,m.status,m.a_name,m.a_club,m.a_logo,m.b_name,m.b_club,m.b_logo,m.sa,m.sb,m.best_of,m.stage,m.stream,m.maps,m.source,m.source_url,m.a_flag,m.b_flag,
  t.name AS t_name, t.logo AS t_logo, ca.name AS a_club_name, ca.ar AS a_ar, ca.logo AS a_club_logo, cb.name AS b_club_name, cb.ar AS b_ar, cb.logo AS b_club_logo`;
const MATCH_FROM = `FROM matches m LEFT JOIN tournaments t ON t.id=m.tournament_id LEFT JOIN clubs ca ON ca.id=m.a_club LEFT JOIN clubs cb ON cb.id=m.b_club`;

const shapeMatch = r => ({
  id: r.id, tournament: r.tournament_id ? { id: r.tournament_id, name: r.t_name, logo: r.t_logo } : null,
  game: r.game, at: r.at, status: r.status, bestOf: r.best_of, stage: r.stage, stream: r.stream, source: r.source, url: r.source_url,
  maps: parseJson(r.maps, []),
  a: { name: r.a_flag && r.a_name ? r.a_name : r.a_club_name || r.a_name, ar: r.a_flag ? '' : r.a_ar || '', club: r.a_club, logo: r.a_flag ? r.a_logo || r.a_club_logo : r.a_club_logo || r.a_logo, score: r.sa, flag: r.a_flag || '', solo: !!r.a_flag },
  b: { name: r.b_flag && r.b_name ? r.b_name : r.b_club_name || r.b_name, ar: r.b_flag ? '' : r.b_ar || '', club: r.b_club, logo: r.b_flag ? r.b_logo || r.b_club_logo : r.b_club_logo || r.b_logo, score: r.sb, flag: r.b_flag || '', solo: !!r.b_flag },
});
const shapeClub = c => c && ({ ...c, aliases: parseJson(c.aliases, []), links: parseJson(c.links, []), ids: undefined });
const shapeTour = t => t && ({ ...t, standings: parseJson(t.standings, []) });

async function matches(db, where, binds, order = 'm.at ASC', limit = 200) {
  const { results } = await db.prepare(`SELECT ${MATCH_COLS} ${MATCH_FROM} WHERE (m.a_club IS NOT NULL OR m.b_club IS NOT NULL OR m.saudi=1) AND ${where} ORDER BY ${order} LIMIT ${limit}`)
    .bind(...binds).all();
  return results.map(shapeMatch);
}

export async function handleApi(req, env, path, user) {
  const db = env.DB;
  const q = new URL(req.url).searchParams;
  const now = new Date();
  let m;

  if (path === '/api/games') return json({ games: GAMES });

  // battle royale lobbies with tournament + game, newest first unless asked otherwise
  const lobbyList = async (where, binds, order = 'l.at DESC', limit = 40) => {
    const { results } = await db.prepare(`SELECT l.*, t.name AS t_name, t.logo AS t_logo, t.id AS t_id FROM lobbies l LEFT JOIN tournaments t ON t.id=l.tournament_id
      WHERE ${where} ORDER BY ${order} LIMIT ${limit}`).bind(...binds).all();
    return results.map(l => ({ id: l.id, title: l.title, at: l.at, end: l.end_at, status: l.status, game: l.game, games: l.games, played: l.played, teams: l.teams,
      tournament: l.t_id ? { id: l.t_id, name: l.t_name, logo: l.t_logo } : null, ...parseJson(l.data, {}) }));
  };

  if (path === '/api/overview') {
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 3 * 3600e3); // Riyadh midnight
    const [live, upcoming, recent, tours, counts] = await Promise.all([
      matches(db, "m.status='live'", []),
      matches(db, "m.status='upcoming' AND m.at >= ?", [new Date(now - 3600e3).toISOString()], 'm.at ASC', 30),
      matches(db, "m.status='done' AND m.at >= ?", [new Date(now - 7 * 864e5).toISOString()], 'm.at DESC', 30),
      db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM tournament_clubs tc WHERE tc.tournament_id=t.id) AS clubs FROM tournaments t
        WHERE t.status IN ('live','upcoming') AND EXISTS (SELECT 1 FROM tournament_clubs tc WHERE tc.tournament_id=t.id)
        ORDER BY CASE t.status WHEN 'live' THEN 0 ELSE 1 END, t.start_date LIMIT 12`).all(),
      db.prepare(`SELECT (SELECT COUNT(*) FROM clubs WHERE active=1) clubs, (SELECT COUNT(*) FROM players WHERE active=1) players,
        (SELECT COUNT(*) FROM tournaments WHERE status='live') live_tournaments, (SELECT COUNT(*) FROM achievements WHERE date >= ?) achievements_year`)
        .bind(`${now.getUTCFullYear()}-01-01`).first(),
    ]);
    const lobbies = await lobbyList("(l.status IN ('live','upcoming') AND l.at <= ?) OR (l.status='done' AND l.end_at >= ?)", [new Date(+now + 7 * 864e5).toISOString(), new Date(now - 7 * 864e5).toISOString()], "CASE l.status WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END, CASE l.status WHEN 'done' THEN -julianday(l.at) ELSE julianday(l.at) END", 12);
    return json({ live, upcoming, recent, lobbies, tournaments: tours.results.map(shapeTour), counts, dayStart: dayStart.toISOString() });
  }

  if (path === '/api/matches') {
    const from = q.get('from') || new Date(now - 864e5).toISOString(), to = q.get('to') || new Date(+now + 7 * 864e5).toISOString();
    const conds = ['m.at >= ?', 'm.at < ?'], binds = [from, to];
    if (q.get('game')) { conds.push('m.game=?'); binds.push(q.get('game')); }
    if (q.get('club')) { conds.push('(m.a_club=? OR m.b_club=?)'); binds.push(q.get('club'), q.get('club')); }
    if (q.get('status')) { conds.push('m.status=?'); binds.push(q.get('status')); }
    const lc = ['l.at >= ?', 'l.at < ?'], lb = [from, to];
    if (q.get('game')) { lc.push('l.game=?'); lb.push(q.get('game')); }
    if (q.get('club')) { lc.push("(',' || l.clubs || ',') LIKE ?"); lb.push(`%,${q.get('club')},%`); }
    if (q.get('status')) { lc.push('l.status=?'); lb.push(q.get('status')); }
    return json({ matches: await matches(db, conds.join(' AND '), binds, 'm.at ASC', 500), lobbies: await lobbyList(lc.join(' AND '), lb, 'l.at ASC', 200) });
  }

  if (path === '/api/tournaments') {
    const status = q.get('status');
    const conds = ['EXISTS (SELECT 1 FROM tournament_clubs tc WHERE tc.tournament_id=t.id)'], binds = [];
    if (status) { conds.push('t.status=?'); binds.push(status); }
    if (q.get('game')) { conds.push('t.game=?'); binds.push(q.get('game')); }
    const { results } = await db.prepare(`SELECT t.id,t.name,t.ar,t.game,t.tier,t.start_date,t.end_date,t.venue,t.prize,t.logo,t.image,t.status,t.source,
      (SELECT group_concat(c.id || '|' || c.name || '|' || c.logo, ';;') FROM tournament_clubs tc JOIN clubs c ON c.id=tc.club_id WHERE tc.tournament_id=t.id) AS clubs
      FROM tournaments t WHERE ${conds.join(' AND ')}
      ORDER BY CASE t.status WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END, CASE t.status WHEN 'done' THEN -julianday(t.end_date) ELSE julianday(t.start_date) END LIMIT 300`)
      .bind(...binds).all();
    return json({ tournaments: results.map(t => ({ ...t, clubs: (t.clubs || '').split(';;').filter(Boolean).map(s => { const [id, name, logo] = s.split('|'); return { id, name, logo }; }) })) });
  }

  if ((m = path.match(/^\/api\/tournaments\/([\w-]+)$/))) {
    const t = await db.prepare('SELECT * FROM tournaments WHERE id=?').bind(m[1]).first();
    if (!t) fail(404, 'not_found');
    const { results: clubs } = await db.prepare(`SELECT c.id,c.name,c.ar,c.logo,tc.placement,tc.prize,tc.roster FROM tournament_clubs tc JOIN clubs c ON c.id=tc.club_id WHERE tc.tournament_id=?
      ORDER BY CASE WHEN tc.placement='' THEN 999 ELSE CAST(tc.placement AS INTEGER) END, c.tier, c.name`).bind(t.id).all();
    const { results: ms } = await db.prepare(`SELECT ${MATCH_COLS} ${MATCH_FROM} WHERE m.tournament_id=? ORDER BY m.at`).bind(t.id).all();
    // every player of each Saudi club in this game (Saudi or not); event-only names from the bracket are added after them
    const ids = clubs.map(c => c.id);
    const { results: pl } = ids.length ? await db.prepare(`SELECT id,handle,name,club_id,game,role,nationality,photo,links FROM players
      WHERE active=1 AND club_id IN (${ids.map(() => '?').join(',')}) ${t.game ? 'AND (game=? OR game=\'\')' : ''} ORDER BY CASE nationality WHEN 'SA' THEN 0 ELSE 1 END, handle`)
      .bind(...ids, ...(t.game ? [t.game] : [])).all() : { results: [] };
    // the lineup the club fielded at this event (from the tournament page); without one, the club's current roster
    const known = new Map();
    const lineup = clubs.flatMap(c => parseJson(c.roster, [])).map(r => (typeof r === 'string' ? r : r.h)).filter(Boolean);
    if (lineup.length) {
      const { results } = await db.prepare(`SELECT id,handle,name,club_id,game,role,nationality,photo,links,team FROM players WHERE active=1 AND lower(handle) IN (${lineup.map(() => '?').join(',')})`)
        .bind(...lineup.map(h => h.toLowerCase())).all();
      for (const p of results) if (!t.game || !p.game || p.game === t.game) known.set(p.handle.toLowerCase(), p);
    }
    const players = c => {
      const ev = parseJson(c.roster, []).map(r => (typeof r === 'string' ? { h: r } : r)).filter(r => r.h);
      if (ev.length) return ev.map(r => {
        const p = known.get(r.h.toLowerCase());
        return p ? { ...p, links: parseJson(p.links, []), nationality: p.nationality || (r.f || '').toUpperCase() } : { handle: r.h, nationality: (r.f || '').toUpperCase(), links: [] };
      }).sort((a, b) => (b.nationality === 'SA') - (a.nationality === 'SA'));
      return pl.filter(p => p.club_id === c.id).map(p => ({ ...p, links: parseJson(p.links, []) }));
    };
    return json({ tournament: shapeTour(t), clubs: clubs.map(c => ({ ...c, lineup: parseJson(c.roster, []).length > 0, roster: players(c) })), matches: ms.map(shapeMatch), lobbies: await lobbyList('l.tournament_id=?', [t.id], 'l.at ASC', 100) });
  }

  if (path === '/api/clubs') {
    const since = new Date(now - 180 * 864e5).toISOString();
    const { results } = await db.prepare(`SELECT c.id,c.name,c.ar,c.logo,c.status,
      (SELECT COUNT(*) FROM players p WHERE p.club_id=c.id AND p.active=1) AS players,
      (SELECT COUNT(*) FROM achievements a WHERE a.club_id=c.id AND a.placement IN ('1','1st')) AS titles,
      (SELECT COUNT(*) FROM matches x WHERE (x.a_club=c.id OR x.b_club=c.id) AND x.status='live') AS live,
      (SELECT MAX(x.at) FROM matches x WHERE (x.a_club=c.id OR x.b_club=c.id)) AS last_match,
      (SELECT COUNT(*) FROM matches x WHERE (x.a_club=c.id OR x.b_club=c.id) AND x.at >= ?) AS recent,
      (SELECT COUNT(*) FROM tournament_clubs tc JOIN tournaments t ON t.id=tc.tournament_id WHERE tc.club_id=c.id AND t.status IN ('live','upcoming')) AS running
      FROM clubs c WHERE c.active=1`).bind(since).all();
    const clubs = results.map(c => ({ ...c, state: c.status && c.status !== 'auto' ? c.status : c.live || c.recent || c.running ? 'active' : 'unknown' }))
      .sort((a, b) => b.live - a.live || (a.state === 'active' ? 0 : a.state === 'unknown' ? 1 : 2) - (b.state === 'active' ? 0 : b.state === 'unknown' ? 1 : 2) || b.titles - a.titles || String(b.last_match || '').localeCompare(String(a.last_match || '')));
    return json({ clubs });
  }

  if ((m = path.match(/^\/api\/clubs\/([\w-]+)$/))) {
    const c = await db.prepare('SELECT * FROM clubs WHERE id=?').bind(m[1]).first();
    if (!c) fail(404, 'not_found');
    const [players, ms, tours, ach] = await Promise.all([
      db.prepare('SELECT id,handle,name,ar,game,role,nationality,photo,links FROM players WHERE club_id=? AND active=1 ORDER BY game,handle').bind(c.id).all(),
      matches(db, '(m.a_club=? OR m.b_club=?) AND m.at >= ?', [c.id, c.id, new Date(now - 120 * 864e5).toISOString()], 'm.at DESC', 300),
      db.prepare(`SELECT t.id,t.name,t.game,t.start_date,t.end_date,t.status,t.logo,t.tier,t.prize,tc.placement,tc.prize AS won FROM tournament_clubs tc JOIN tournaments t ON t.id=tc.tournament_id
        WHERE tc.club_id=? ORDER BY t.start_date DESC LIMIT 300`).bind(c.id).all(),
      db.prepare('SELECT a.*, t.logo AS t_logo FROM achievements a LEFT JOIN tournaments t ON t.id=a.tournament_id WHERE a.club_id=? ORDER BY a.date DESC LIMIT 300').bind(c.id).all(),
    ]);
    return json({ club: shapeClub(c), players: players.results, matches: ms, tournaments: tours.results, achievements: ach.results, lobbies: await lobbyList("(',' || l.clubs || ',') LIKE ?", [`%,${c.id},%`], 'l.at DESC', 60) });
  }

  if (path === '/api/players') {
    const { results } = await db.prepare(`SELECT p.id,p.handle,p.name,p.ar,p.game,p.role,p.nationality,p.photo,p.links,p.club_id,p.team,c.name AS club_name,c.ar AS club_ar,c.logo AS club_logo
      FROM players p LEFT JOIN clubs c ON c.id=p.club_id WHERE p.active=1 ORDER BY CASE p.nationality WHEN 'SA' THEN 0 ELSE 1 END, p.handle LIMIT 2000`).all();
    return json({ players: results });
  }

  if ((m = path.match(/^\/api\/players\/([\w-]+)$/))) {
    const p = await db.prepare('SELECT p.*, c.name AS club_name, c.logo AS club_logo FROM players p LEFT JOIN clubs c ON c.id=p.club_id WHERE p.id=?').bind(m[1]).first();
    const feedRow = p ? await db.prepare('SELECT data FROM player_feed WHERE player_id=?').bind(p.id).first() : null;
    if (!p) fail(404, 'not_found');
    const ach = await db.prepare('SELECT * FROM achievements WHERE player_id=? ORDER BY date DESC').bind(p.id).all();
    const ms = p.club_id ? await matches(db, '(m.a_club=? OR m.b_club=?) AND m.game=? AND m.at >= ?', [p.club_id, p.club_id, p.game, new Date(now - 60 * 864e5).toISOString()], 'm.at DESC', 40) : [];
    const sg = parseJson(p.ids, {}).startgg || '';
    return json({ player: { ...p, links: parseJson(p.links, []), ids: undefined, startgg: sg }, achievements: ach.results, matches: ms, startgg: feedRow ? parseJson(feedRow.data, null) : null });
  }

  if (path === '/api/achievements') {
    const year = q.get('year');
    const { results } = await db.prepare(`SELECT a.*, c.name AS club_name, c.ar AS club_ar, c.logo AS club_logo, p.handle AS player_handle, p.photo AS player_photo, t.logo AS t_logo, t.tier AS t_tier,
      (SELECT group_concat(x.handle || '|' || x.photo || '|' || x.nationality, ';;') FROM (SELECT handle, photo, nationality FROM players WHERE club_id=a.club_id AND game=a.game AND active=1 LIMIT 6) x) AS roster
      FROM achievements a LEFT JOIN clubs c ON c.id=a.club_id LEFT JOIN players p ON p.id=a.player_id LEFT JOIN tournaments t ON t.id=a.tournament_id
      ${year ? "WHERE substr(a.date,1,4)=?" : ''} ORDER BY a.date DESC LIMIT 500`).bind(...(year ? [year] : [])).all();
    // one card per club per tournament placement: per-player records of the same title are folded together
    const seen = new Map(), out = [];
    for (const a of results) {
      const key = a.club_id ? `${a.club_id}|${a.tournament_id || a.title.toLowerCase()}|${a.placement}` : `${a.id}`;
      const roster = (a.roster || '').split(';;').filter(Boolean).map(r => { const [handle, photo, nationality] = r.split('|'); return { handle, photo, nationality }; });
      if (seen.has(key)) {
        const first = seen.get(key);
        if (a.player_handle && !first.winners.includes(a.player_handle)) first.winners.push(a.player_handle);
        continue;
      }
      const rec = { ...a, roster, winners: a.player_handle ? [a.player_handle] : [] };
      seen.set(key, rec); out.push(rec);
    }
    return json({ achievements: out });
  }

  if (path === '/api/office') {
    const [live, upcoming, recent, titles] = await Promise.all([
      matches(db, "m.status='live'", [], 'm.at ASC', 12),
      matches(db, "m.status='upcoming' AND m.at >= ?", [new Date(now - 1800e3).toISOString()], 'm.at ASC', 10),
      matches(db, "m.status='done' AND m.at >= ?", [new Date(now - 3 * 864e5).toISOString()], 'm.at DESC', 12),
      db.prepare(`SELECT a.*, c.name AS club_name, c.ar AS club_ar, c.logo AS club_logo, t.logo AS t_logo, t.tier AS t_tier,
        (SELECT group_concat(x.handle || '|' || x.photo || '|' || x.nationality, ';;') FROM (SELECT handle, photo, nationality FROM players WHERE club_id=a.club_id AND game=a.game AND active=1 LIMIT 6) x) AS roster
        FROM achievements a LEFT JOIN clubs c ON c.id=a.club_id LEFT JOIN tournaments t ON t.id=a.tournament_id WHERE a.placement IN ('1','1st') ORDER BY a.date DESC LIMIT 6`).all(),
    ]);
    return json({ live, upcoming, recent, titles: titles.results.map(a => ({ ...a, roster: (a.roster || '').split(';;').filter(Boolean).map(r => { const [handle, photo, nationality] = r.split('|'); return { handle, photo, nationality }; }) })), now: new Date().toISOString() });
  }

  if (path === '/api/search') {
    const s = `%${(q.get('q') || '').trim().slice(0, 60)}%`;
    if (s.length < 4) return json({ clubs: [], players: [], tournaments: [] });
    const [c, p, t] = await Promise.all([
      db.prepare('SELECT id,name,ar,logo FROM clubs WHERE active=1 AND (name LIKE ? OR ar LIKE ? OR aliases LIKE ?) LIMIT 8').bind(s, s, s).all(),
      db.prepare('SELECT id,handle,name,game FROM players WHERE active=1 AND (handle LIKE ? OR name LIKE ? OR ar LIKE ?) LIMIT 8').bind(s, s, s).all(),
      db.prepare('SELECT id,name,game,status FROM tournaments WHERE name LIKE ? OR ar LIKE ? ORDER BY start_date DESC LIMIT 8').bind(s, s).all(),
    ]);
    return json({ clubs: c.results, players: p.results, tournaments: t.results });
  }

  return null;
}
