// Sync orchestrator: runs from the Cron Trigger (every minute) and from the admin "sync now" button.
// Each source has its own cadence so we stay inside every provider's rate limits.
import { nowIso, norm, parseJson, uid, setting, setSetting } from './util.js';
import * as pandascore from './sources/pandascore.js';
import * as liquipedia from './sources/liquipedia.js';
import * as startgg from './sources/startgg.js';
import * as faceit from './sources/faceit.js';
import * as opendota from './sources/opendota.js';
import * as lpsnapshot from './sources/lpsnapshot.js';
import { SEED, SEED_VERSION } from './seed.js';

// Loads the first-run data once (and again only if SEED_VERSION is raised)
const SCHEMA_VERSION = 6;
const UPGRADES = [
  "ALTER TABLE users ADD COLUMN perms TEXT NOT NULL DEFAULT '{}'",
  "ALTER TABLE clubs ADD COLUMN status TEXT NOT NULL DEFAULT 'auto'",          // auto | active | inactive | unknown
  "ALTER TABLE matches ADD COLUMN a_flag TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE matches ADD COLUMN b_flag TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE matches ADD COLUMN saudi INTEGER NOT NULL DEFAULT 0",            // a Saudi player without a club is on one side
  "CREATE TABLE IF NOT EXISTS team_logos (k TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', logo TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS lp_hashes (k TEXT PRIMARY KEY, h TEXT NOT NULL)",
  "ALTER TABLE players ADD COLUMN team TEXT NOT NULL DEFAULT ''",               // current team name when it is not a tracked Saudi club
  "CREATE TABLE IF NOT EXISTS player_feed (player_id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', updated TEXT NOT NULL DEFAULT '')",
  // battle royale lobbies: one row per lobby/day with Saudi teams' rank, points and kills
  "CREATE TABLE IF NOT EXISTS lobbies (id TEXT PRIMARY KEY, tournament_id TEXT, game TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, end_at TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'upcoming', games INTEGER NOT NULL DEFAULT 0, played INTEGER NOT NULL DEFAULT 0, teams INTEGER NOT NULL DEFAULT 0, clubs TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', updated TEXT NOT NULL DEFAULT '')",
  "CREATE INDEX IF NOT EXISTS lobbies_at ON lobbies(at)",
];
async function ensureSchema(env) {
  const v = await setting(env.DB, 'schema_version', 1);
  if (v >= SCHEMA_VERSION) return;
  for (const sql of UPGRADES) { try { await env.DB.prepare(sql).run(); } catch (e) { if (!/duplicate column|already exists/i.test(e.message)) throw e; } }
  await setSetting(env.DB, 'schema_version', SCHEMA_VERSION);
}
export async function ensureSeed(env) {
  await ensureSchema(env);
  const v = await setting(env.DB, 'seed_version', 0);
  if (v >= SEED_VERSION) return false;
  for (let i = 0; i < SEED.length; i += 40) await env.DB.batch(SEED.slice(i, i + 40).map(s => env.DB.prepare(s)));
  await setSetting(env.DB, 'seed_version', SEED_VERSION);
  return true;
}

// minutes between runs for each job
const JOBS = [
  { id: 'pandascore.live', every: 1, need: 'PANDASCORE_TOKEN', run: pandascore.live },
  { id: 'pandascore.schedule', every: 15, need: 'PANDASCORE_TOKEN', run: pandascore.schedule },
  { id: 'pandascore.discover', every: 720, need: 'PANDASCORE_TOKEN', run: pandascore.discover },
  { id: 'faceit.tracked', every: 2, need: 'FACEIT_KEY', run: faceit.tracked },
  { id: 'startgg.saudi', every: 30, need: 'STARTGG_TOKEN', run: startgg.saudi },
  { id: 'startgg.tracked', every: 3, need: 'STARTGG_TOKEN', run: startgg.tracked },
  { id: 'startgg.players', every: 4, need: 'STARTGG_TOKEN', run: startgg.players },
  { id: 'liquipedia.matches', every: 5, need: 'LIQUIPEDIA_KEY', run: liquipedia.matches },
  { id: 'liquipedia.placements', every: 180, need: 'LIQUIPEDIA_KEY', run: liquipedia.placements },
  { id: 'liquipedia.discover', every: 1440, need: 'LIQUIPEDIA_KEY', run: liquipedia.discover },
  { id: 'liquipedia.snapshot', every: 0, need: null, run: lpsnapshot.snapshot },
  { id: 'opendota.live', every: 5, need: null, run: opendota.live },
  { id: 'housekeeping', every: 60, need: null, run: housekeeping },
];

export function sourceStatus(env) {
  return [
    { id: 'pandascore', label: 'PandaScore', secret: 'PANDASCORE_TOKEN', ok: !!env.PANDASCORE_TOKEN, covers: 'CS2, VALORANT, Dota 2, LoL, R6, Overwatch, Rocket League, CoD, PUBG, MLBB, EA FC, StarCraft' },
    { id: 'liquipedia', label: 'Liquipedia (LPDB)', secret: 'LIQUIPEDIA_KEY', ok: !!env.LIQUIPEDIA_KEY, covers: 'All games, rosters, placements, Saudi club discovery' },
    { id: 'startgg', label: 'start.gg', secret: 'STARTGG_TOKEN', ok: !!env.STARTGG_TOKEN, covers: 'Saudi fighters: upcoming matches & events, results and placements; Saudi community tournaments' },
    { id: 'faceit', label: 'FACEIT', secret: 'FACEIT_KEY', ok: !!env.FACEIT_KEY, covers: 'ESL / FACEIT championships you add under Tracking' },
    { id: 'opendota', label: 'OpenDota', secret: null, ok: true, covers: 'Dota 2 live scores (no key needed)' },
  ];
}

export async function runSync(env, { force = false, only = null } = {}) {
  await ensureSeed(env);
  const last = (await setting(env.DB, 'sync_last', {})) || {};
  if (!force && (await setting(env.DB, 'sync_paused', false))) return [];
  const now = Date.now();
  const ctx = await context(env);
  const out = [];
  for (const job of JOBS) {
    if (only && !job.id.startsWith(only)) continue;
    if (job.need && !env[job.need]) continue;
    if (!force && last[job.id] && now - last[job.id] < job.every * 60e3 - 5e3) continue;
    last[job.id] = now;
    let res;
    try { res = { ok: 1, ...(await job.run(env, ctx)) }; }
    catch (e) { res = { ok: 0, message: String(e.message || e).slice(0, 300) }; }
    out.push({ job: job.id, ...res });
    await env.DB.prepare('INSERT INTO sync_log(at,source,ok,message,changed) VALUES(?,?,?,?,?)')
      .bind(nowIso(), job.id, res.ok, res.message || '', res.changed || 0).run();
  }
  await setSetting(env.DB, 'sync_last', last);
  return out;
}

// Builds the club matcher used by every source
export async function context(env) {
  const { results: clubs } = await env.DB.prepare('SELECT id,name,aliases,ids,logo FROM clubs WHERE active=1').all();
  const byName = new Map(), byProvider = new Map();
  for (const c of clubs) {
    for (const n of [c.name, ...parseJson(c.aliases, [])]) { const k = norm(n); if (k) byName.set(k, c); }
    const ids = parseJson(c.ids, {});
    for (const [prov, v] of Object.entries(ids)) {
      for (const x of [].concat(typeof v === 'object' && !Array.isArray(v) ? Object.values(v) : v)) byProvider.set(`${prov}:${x}`, c);
    }
  }
  const { results: tracked } = await env.DB.prepare('SELECT id,label,game FROM tracked').all();
  const index = c => {
    for (const n of [c.name, ...parseJson(c.aliases, [])]) { const k = norm(n); if (k && !byName.has(k)) byName.set(k, c); }
    for (const [prov, v] of Object.entries(parseJson(c.ids, {}))) for (const x of [].concat(v)) byProvider.set(`${prov}:${x}`, c);
  };
  return {
    clubs, tracked, add: index,
    // returns club or null. `country` is the provider's country (ISO-2) when known.
    match(name, { provider, id, country } = {}) {
      if (provider && id != null) { const c = byProvider.get(`${provider}:${id}`); if (c) return c; }
      const c = byName.get(norm(name));
      if (!c) return null;
      if (country && country.toUpperCase() !== 'SA' && !parseJson(c.ids, {})[provider]) return null; // foreign team with same short name
      return c;
    },
    saudiNames() { return clubs.flatMap(c => [c.name, ...parseJson(c.aliases, [])]); },
  };
}

// ---------- upserts shared by sources ----------
export async function upsertTournament(env, t) {
  const row = {
    ext: t.ext, name: t.name, game: t.game || '', tier: t.tier || '', start_date: t.start || '', end_date: t.end || '',
    venue: t.venue || '', prize: t.prize || '', format: t.format || '', stream: t.stream || '', logo: t.logo || '',
    image: t.image || '', status: t.status || statusFromDates(t.start, t.end), source: t.source, source_url: t.url || '',
    standings: JSON.stringify(t.standings || []),
  };
  const existing = await env.DB.prepare('SELECT id,locked FROM tournaments WHERE ext=?').bind(t.ext).first();
  if (existing) {
    if (!existing.locked) {
      await env.DB.prepare(`UPDATE tournaments SET name=?,game=?,tier=?,start_date=?,end_date=?,venue=?,prize=?,format=COALESCE(NULLIF(?,''),format),
        stream=COALESCE(NULLIF(?,''),stream),logo=COALESCE(NULLIF(?,''),logo),image=COALESCE(NULLIF(?,''),image),status=?,source_url=?,
        standings=CASE WHEN ?='[]' THEN standings ELSE ? END,updated=? WHERE id=?`)
        .bind(row.name, row.game, row.tier, row.start_date, row.end_date, row.venue, row.prize, row.format, row.stream, row.logo, row.image,
          row.status, row.source_url, row.standings, row.standings, nowIso(), existing.id).run();
    }
    return existing.id;
  }
  const id = uid('t_');
  await env.DB.prepare(`INSERT INTO tournaments(id,ext,name,game,tier,start_date,end_date,venue,prize,format,stream,logo,image,status,standings,source,source_url,updated)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, row.ext, row.name, row.game, row.tier, row.start_date, row.end_date, row.venue, row.prize, row.format, row.stream, row.logo,
      row.image, row.status, row.standings, row.source, row.source_url, nowIso()).run();
  return id;
}

export async function linkClub(env, tournamentId, clubId, extra = {}) {
  if (!tournamentId || !clubId) return;
  const roster = extra.roster?.length ? JSON.stringify(extra.roster) : '';
  await env.DB.prepare(`INSERT INTO tournament_clubs(tournament_id,club_id,placement,prize,roster) VALUES(?,?,?,?,COALESCE(NULLIF(?,''),'[]'))
    ON CONFLICT(tournament_id,club_id) DO UPDATE SET placement=COALESCE(NULLIF(excluded.placement,''),placement), prize=COALESCE(NULLIF(excluded.prize,''),prize),
      roster=CASE WHEN ?<>'' THEN ? ELSE roster END`)
    .bind(tournamentId, clubId, extra.placement || '', extra.prize || '', roster, roster, roster).run();
}

// m: {ext, tournamentId, game, at, status, a:{name,club,logo}, b:{...}, sa, sb, bestOf, stage, stream, source, url, maps}
async function cachedLogo(env, name) {
  const r = await env.DB.prepare('SELECT logo FROM team_logos WHERE k=?').bind(norm(name)).first();
  return r?.logo || '';
}
export async function upsertMatch(env, m) {
  // a club an admin marked inactive (closed / withdrawn) gets no new upcoming matches; its history stays
  if (Date.parse(m.at) > Date.now() && (m.a.club || m.b.club)) {
    const ids = [m.a.club, m.b.club].filter(Boolean);
    const off = await env.DB.prepare(`SELECT 1 FROM clubs WHERE status='inactive' AND id IN (${ids.map(() => '?').join(',')}) LIMIT 1`).bind(...ids).first();
    if (off) { await env.DB.prepare('DELETE FROM matches WHERE ext=? AND locked=0').bind(m.ext).run(); return 0; }
  }
  if (!m.a.logo) m.a.logo = await cachedLogo(env, m.a.name);
  if (!m.b.logo) m.b.logo = await cachedLogo(env, m.b.name);
  const saudi = m.a.club || m.b.club || m.a.saudi || m.b.saudi ? 1 : 0;
  const r = await env.DB.prepare(`INSERT INTO matches(id,ext,tournament_id,game,at,status,a_name,a_club,a_logo,b_name,b_club,b_logo,sa,sb,best_of,stage,stream,maps,source,source_url,updated,a_flag,b_flag,saudi)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(ext) DO UPDATE SET tournament_id=COALESCE(excluded.tournament_id,tournament_id),at=excluded.at,status=excluded.status,
      a_name=excluded.a_name,a_club=COALESCE(excluded.a_club,a_club),a_logo=COALESCE(NULLIF(excluded.a_logo,''),a_logo),
      b_name=excluded.b_name,b_club=COALESCE(excluded.b_club,b_club),b_logo=COALESCE(NULLIF(excluded.b_logo,''),b_logo),
      sa=excluded.sa,sb=excluded.sb,best_of=COALESCE(excluded.best_of,best_of),stage=COALESCE(NULLIF(excluded.stage,''),stage),
      stream=COALESCE(NULLIF(excluded.stream,''),stream),maps=CASE WHEN excluded.maps='[]' THEN maps ELSE excluded.maps END,
      source_url=excluded.source_url,updated=excluded.updated,a_flag=excluded.a_flag,b_flag=excluded.b_flag,saudi=excluded.saudi
    WHERE locked=0 AND (status IS NOT excluded.status OR sa IS NOT excluded.sa OR sb IS NOT excluded.sb OR at IS NOT excluded.at OR tournament_id IS NOT excluded.tournament_id OR a_logo IS NOT excluded.a_logo OR b_logo IS NOT excluded.b_logo)`)
    .bind(uid('m_'), m.ext, m.tournamentId || null, m.game || '', m.at, m.status, m.a.name, m.a.club || null, m.a.logo || '',
      m.b.name, m.b.club || null, m.b.logo || '', m.sa ?? null, m.sb ?? null, m.bestOf || null, m.stage || '', m.stream || '',
      JSON.stringify(m.maps || []), m.source, m.url || '', nowIso(), m.a.flag || '', m.b.flag || '', saudi).run();
  if (m.tournamentId) { await linkClub(env, m.tournamentId, m.a.club); await linkClub(env, m.tournamentId, m.b.club); }
  return r.meta?.changes || 0;
}

export async function upsertAchievement(env, a) {
  const r = await env.DB.prepare(`INSERT INTO achievements(id,ext,club_id,player_id,tournament_id,title,game,placement,prize,date,source,source_url,updated)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(ext) DO UPDATE SET placement=excluded.placement,prize=excluded.prize,title=excluded.title,updated=excluded.updated WHERE locked=0 AND (placement IS NOT excluded.placement OR prize IS NOT excluded.prize)`)
    .bind(uid('a_'), a.ext, a.club || null, a.player || null, a.tournamentId || null, a.title, a.game || '', a.placement || '',
      a.prize || '', a.date, a.source, a.url || '', nowIso()).run();
  return r.meta?.changes || 0;
}

export async function addClub(env, c) {
  const id = c.id || uid('c_');
  await env.DB.prepare(`INSERT INTO clubs(id,name,ar,logo,country,aliases,links,ids,tier,active,source,updated) VALUES(?,?,?,?,?,?,?,?,?,1,?,?)
    ON CONFLICT(id) DO NOTHING`)
    .bind(id, c.name, c.ar || '', c.logo || '', 'SA', JSON.stringify(c.aliases || []), JSON.stringify(c.links || []),
      JSON.stringify(c.ids || {}), c.tier || 3, c.source || '', nowIso()).run();
  return id;
}

// Add a provider id to an existing club so future matches resolve instantly
export async function rememberId(env, club, provider, id) {
  const ids = parseJson(club.ids, {});
  const list = [].concat(ids[provider] || []);
  if (list.includes(id)) return;
  ids[provider] = [...list, id];
  club.ids = JSON.stringify(ids);
  club._ctx?.add?.(club);
  await env.DB.prepare('UPDATE clubs SET ids=?,updated=? WHERE id=?').bind(club.ids, nowIso(), club.id).run();
}

export function statusFromDates(start, end) {
  const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10); // Riyadh date
  if (end && end < today) return 'done';
  if (start && start <= today) return 'live';
  return 'upcoming';
}

// Same event arriving from two sources (or the old manual archive) is merged into one record
const RANK = { liquipedia: 4, pandascore: 3, startgg: 2, faceit: 2, manual: 1 };
const toks = n => new Set(String(n).toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').split(' ').filter(w => w.length > 1 && !['the', 'season', 'stage'].includes(w)));
const similar = (a, b) => { const A = toks(a), B = toks(b); let i = 0; for (const x of A) if (B.has(x)) i++; return i / Math.max(1, Math.min(A.size, B.size)) >= 0.75 && i >= 2; };
const overlap = (a, b) => !a.start_date || !b.start_date || a.start_date === '-' || b.start_date === '-' ||
  (a.start_date <= (b.end_date || b.start_date) && b.start_date <= (a.end_date || a.start_date));
export async function dedupe(env) {
  const { results } = await env.DB.prepare('SELECT id,name,game,start_date,end_date,source,locked,ar,description FROM tournaments').all();
  const byGame = {};
  for (const t of results) (byGame[t.game] ||= []).push(t);
  let merged = 0;
  const gone = new Set();
  for (const list of Object.values(byGame)) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (gone.has(a.id) || gone.has(b.id) || !similar(a.name, b.name) || !overlap(a, b)) continue;
      const [keep, drop] = (b.locked - a.locked || (RANK[b.source] || 0) - (RANK[a.source] || 0)) > 0 ? [b, a] : [a, b];
      await env.DB.batch([
        env.DB.prepare('UPDATE matches SET tournament_id=? WHERE tournament_id=?').bind(keep.id, drop.id),
        env.DB.prepare('UPDATE achievements SET tournament_id=? WHERE tournament_id=?').bind(keep.id, drop.id),
        env.DB.prepare(`INSERT INTO tournament_clubs(tournament_id,club_id,placement,prize,roster) SELECT ?,club_id,placement,prize,roster FROM tournament_clubs WHERE tournament_id=?
          ON CONFLICT DO UPDATE SET placement=CASE WHEN placement='' THEN excluded.placement ELSE placement END, roster=CASE WHEN roster='[]' THEN excluded.roster ELSE roster END`).bind(keep.id, drop.id),
        env.DB.prepare("UPDATE tournaments SET ar=CASE WHEN ar='' THEN ? ELSE ar END, description=CASE WHEN description='' THEN ? ELSE description END WHERE id=?").bind(drop.ar || '', drop.description || '', keep.id),
        env.DB.prepare('DELETE FROM tournaments WHERE id=?').bind(drop.id),
      ]);
      gone.add(drop.id); merged++;
    }
  }
  // duplicate matches: same tournament, same two teams, within 3 hours → keep the best source
  const { results: dm } = await env.DB.prepare(`SELECT a.id AS a_id, a.source AS a_src, a.locked AS a_lock, b.id AS b_id, b.source AS b_src, b.locked AS b_lock FROM matches a JOIN matches b
    ON a.id < b.id AND a.tournament_id = b.tournament_id AND a.tournament_id IS NOT NULL
    AND ((a.a_club IS b.a_club AND a.b_club IS b.b_club) OR (a.a_club IS b.b_club AND a.b_club IS b.a_club)) AND (a.a_club IS NOT NULL OR a.b_club IS NOT NULL)
    AND abs(julianday(a.at) - julianday(b.at)) < 0.125 LIMIT 200`).all();
  for (const r of dm) {
    const dropId = (r.b_lock - r.a_lock || (RANK[r.b_src] || 0) - (RANK[r.a_src] || 0)) > 0 ? r.a_id : r.b_id;
    await env.DB.prepare('DELETE FROM matches WHERE id=?').bind(dropId).run(); merged++;
  }
  return merged;
}

// Sub-teams (Falcons PH, Falcons Vega, Twisted Minds Orchid, Stallions Lyra...) belong to their parent club
const SUB = /^(ph|mena|vega|force|lyra|orchid|fe|female|women|ladies|academy|acad|blue|black|white|green|red|gold|jr|junior|youth|x|ac|b|2|ii|mobile|pc|sea|na|eu|br|latam|apac|kr|jp|cn|id|my|th|vn|tr|ar|global|int|international)+$/;
export async function mergeClub(env, dropId, keepId) {
  if (!dropId || !keepId || dropId === keepId) return false;
  const [drop, keep] = await Promise.all([dropId, keepId].map(id => env.DB.prepare('SELECT * FROM clubs WHERE id=?').bind(id).first()));
  if (!drop || !keep) return false;
  const aliases = [...new Set([...parseJson(keep.aliases, []), drop.name, ...parseJson(drop.aliases, [])])].filter(a => a !== keep.name).slice(0, 60);
  const ids = parseJson(keep.ids, {});
  for (const [k, v] of Object.entries(parseJson(drop.ids, {}))) ids[k] = [...new Set([...[].concat(ids[k] || []), ...[].concat(v)])];
  const links = [...new Set([...parseJson(keep.links, []), ...parseJson(drop.links, [])])].slice(0, 12);
  await env.DB.batch([
    env.DB.prepare("UPDATE clubs SET aliases=?, ids=?, links=?, logo=CASE WHEN logo='' THEN ? ELSE logo END, updated=? WHERE id=?").bind(JSON.stringify(aliases), JSON.stringify(ids), JSON.stringify(links), drop.logo || '', nowIso(), keep.id),
    env.DB.prepare('UPDATE players SET club_id=? WHERE club_id=?').bind(keep.id, drop.id),
    env.DB.prepare('UPDATE matches SET a_club=? WHERE a_club=?').bind(keep.id, drop.id),
    env.DB.prepare('UPDATE matches SET b_club=? WHERE b_club=?').bind(keep.id, drop.id),
    env.DB.prepare('UPDATE achievements SET club_id=? WHERE club_id=?').bind(keep.id, drop.id),
    env.DB.prepare(`INSERT INTO tournament_clubs(tournament_id,club_id,placement,prize,roster) SELECT tournament_id,?,placement,prize,roster FROM tournament_clubs WHERE club_id=?
      ON CONFLICT DO UPDATE SET placement=CASE WHEN placement='' THEN excluded.placement ELSE placement END`).bind(keep.id, drop.id),
    env.DB.prepare('DELETE FROM clubs WHERE id=?').bind(drop.id),
  ]);
  return true;
}
async function mergeSubTeams(env) {
  const { results } = await env.DB.prepare('SELECT id,name,aliases,tier,source FROM clubs').all();
  const keyed = results.map(c => ({ ...c, k: norm(c.name) })).filter(c => c.k.length >= 2).sort((a, b) => a.k.length - b.k.length || a.tier - b.tier);
  let merged = 0; const gone = new Set();
  for (const sub of keyed) {
    if (gone.has(sub.id)) continue;
    const parent = keyed.find(p => p.id !== sub.id && !gone.has(p.id) && p.k.length >= 3 && (sub.k === p.k ? (p.tier < sub.tier || (p.tier === sub.tier && p.id < sub.id)) : sub.k.startsWith(p.k) && SUB.test(sub.k.slice(p.k.length))));
    if (parent && await mergeClub(env, sub.id, parent.id)) { gone.add(sub.id); merged++; }
  }
  return merged;
}

async function housekeeping(env) {
  const merged = (await dedupe(env)) + (await mergeSubTeams(env));
  // tournaments: refresh status from dates (manual ones too, unless locked)
  const { results } = await env.DB.prepare("SELECT id,start_date,end_date,status FROM tournaments WHERE locked=0 AND status!='done'").all();
  let changed = 0;
  for (const t of results) {
    const s = statusFromDates(t.start_date, t.end_date);
    if (s !== t.status) { await env.DB.prepare('UPDATE tournaments SET status=? WHERE id=?').bind(s, t.id).run(); changed++; }
  }
  // "live" matches that no provider touched for 6h are probably finished
  await env.DB.prepare("UPDATE matches SET status='done' WHERE status='live' AND updated < ? AND locked=0")
    .bind(new Date(Date.now() - 6 * 3600e3).toISOString()).run();
  // one achievement per club per tournament placement (older data stored one per player)
  await env.DB.prepare(`DELETE FROM achievements WHERE club_id IS NOT NULL AND id NOT IN (
      SELECT MIN(id) FROM achievements WHERE club_id IS NOT NULL GROUP BY club_id, COALESCE(tournament_id, lower(title)), placement)`).run();
  await env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(nowIso()).run();
  await env.DB.prepare('DELETE FROM sync_log WHERE at < ?').bind(new Date(Date.now() - 7 * 864e5).toISOString()).run();
  return { changed: changed + merged, message: merged ? `merged ${merged} duplicates` : '' };
}
